'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { EventEmitter } = require('node:events');
const AdmZip = require('adm-zip');
const semver = require('semver');
const { fetch } = require('undici');
const { exists, readJson, lstat, readJournal, writeJson, validateSlot, safeArchivePath } = require('./files.cjs');
const { run, exec, killTree, delay, cleanEnvironment } = require('./processes.cjs');
const { npmCacheEnvironment } = require('./cache.cjs');
const { cleanupRuntimeFiles } = require('./runtime-cleanup.cjs');

const NODE = Object.freeze({
  version: '24.22.3',
  url: 'https://nodejs.org/dist/v24.22.3/node-v24.22.3-win-x64.zip',
  sha256: 'e612af99f626ab415ea225af6bce5c971feb448cb5cae250bb1c3fa50c5f7d9f',
});
const BASELINE = '0.17.0';
const GIT = Object.freeze({
  url: 'https://github.com/git-for-windows/git/releases/download/v2.56.1.windows.1/PortableGit-2.56.1-64-bit.7z.exe',
  sha256: '9dd04a608ceb5f6ab32a73709e0ecb159d211da71b697c45ff81f6dd0c6b49c7',
});

function compatibleReleases(metadata) {
  const latest = metadata['dist-tags']?.latest;
  if (!semver.valid(latest) || semver.prerelease(latest) || !metadata.versions?.[latest]) throw new Error('更新源返回了无效稳定版本');
  return Object.entries(metadata.versions).filter(([version, pkg]) => semver.valid(version) && !semver.prerelease(version) &&
    semver.gte(version, BASELINE) && semver.lte(version, latest) && semver.satisfies(NODE.version, pkg?.engines?.node || '*'))
    .map(([version]) => version).sort(semver.rcompare);
}

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function extractNode(archive, target) {
  const zip = new AdmZip(archive);
  let bytes = 0;
  const seen = new Set();
  for (const entry of zip.getEntries()) {
    const name = entry.entryName.replace(/\/$/, '');
    if (!safeArchivePath(name) || seen.has(name.toLowerCase()) || !name.startsWith(`node-v${NODE.version}-win-x64`)) throw new Error('Node.js 压缩包内容无效');
    if (((entry.attr >>> 16) & 0o170000) === 0o120000) throw new Error('压缩包不能包含符号链接');
    seen.add(name.toLowerCase());
    bytes += entry.header.size;
    if (bytes > 1024 ** 3 || seen.size > 50_000) throw new Error('Node.js 压缩包超过限制');
  }
  zip.extractAllTo(target, false);
}

class Runtime extends EventEmitter {
  constructor({ root, settings, network, logger, backups, proxyController }) {
    super();
    Object.assign(this, { root, settings, network, logger, backups, proxyController });
    this.runtimes = path.join(root, 'runtimes');
    this.activeFile = path.join(root, 'active.json');
    this.journalFile = path.join(root, 'upgrade.json');
    this.active = null;
    this.child = null;
    this.port = null;
    this.password = null;
    this.gitPaths = [];
    this.status = 'stopped';
    this.progress = '';
    this.busy = false;
    this.error = '';
    this.latest = null;
    this.startedAt = 0;
    this.memoryBytes = null;
    this.systemNodeDirectory = null;
  }
  snapshot() {
    return { status: this.status, progress: this.progress, busy: this.busy, error: this.error, version: this.active?.version || '', latest: this.latest, updateAvailable: Boolean(this.active && this.latest && semver.gt(this.latest, this.active.version)), installed: Boolean(this.active), port: this.port, pid: this.child?.pid || null, startedAt: this.startedAt, memoryBytes: this.memoryBytes };
  }
  update(values) { Object.assign(this, values); this.emit('state', this.snapshot()); }
  slotDirectory(slot = this.active?.slot) { return path.join(this.runtimes, validateSlot(slot)); }
  nodeDirectory() { return path.join(this.root, 'tools', `node-${NODE.version}`); }
  node() { return path.join(this.nodeDirectory(), 'node.exe'); }
  npm() { return path.join(this.nodeDirectory(), 'node_modules', 'npm', 'bin', 'npm-cli.js'); }
  async findSystemNodeDirectory() {
    if (this.systemNodeDirectory !== null) return this.systemNodeDirectory;
    if (process.platform !== 'win32') {
      this.systemNodeDirectory = '';
      return this.systemNodeDirectory;
    }
    const privateNodeDirectory = path.resolve(this.nodeDirectory()).toLowerCase();
    try {
      const { stdout } = await exec('where.exe', ['node.exe'], { windowsHide: true });
      const candidate = stdout.split(/\r?\n/).map(value => value.trim()).find(value => {
        if (!value) return false;
        const directory = path.resolve(path.dirname(value)).toLowerCase();
        return directory !== privateNodeDirectory;
      });
      this.systemNodeDirectory = candidate ? path.dirname(candidate) : '';
    } catch {
      this.systemNodeDirectory = '';
    }
    return this.systemNodeDirectory;
  }
  async init() {
    await fs.mkdir(this.runtimes, { recursive: true });
    await this.backups.recover();
    const journal = await readJournal(this.journalFile);
    if (journal) {
      if (!semver.valid(journal.candidate?.version) || (journal.previous !== null &&
          (!semver.valid(journal.previous?.version) || !journal.backupId))) throw new Error('运行环境恢复记录无效');
      validateSlot(journal.candidate.slot);
      if (journal.previous !== null) {
        validateSlot(journal.previous.slot);
        await writeJson(this.activeFile, journal.previous);
      } else await fs.rm(this.activeFile, { force: true });
      if (journal.backupId) await this.backups.restore(journal.backupId);
      await fs.unlink(this.journalFile);
      this.logger.log(journal.previous?.slot === journal.candidate.slot ? '已回滚中断的快照还原' : '已回滚中断的运行环境更新');
    }
    this.active = await readJson(this.activeFile, null);
    if (this.active !== null) {
      validateSlot(this.active.slot);
      if (!semver.valid(this.active.version)) throw new Error('已安装版本记录无效');
      await this.validate(this.slotDirectory(), this.active.version);
    }
    if (!this.busy && !this.child) await this.cleanup({ startup: true, protectedIds: [journal?.backupId, journal?.restoreId] });
    this.update({});
  }
  async cleanup({ startup = false, obsoleteSlot, protectedIds = null } = {}) {
    try {
      if (!(await lstat(this.root))?.isDirectory() || await this.recoveryPending()) return;
      await cleanupRuntimeFiles(this.root, this.active?.slot, this.logger, { startup, obsoleteSlot });
      if (this.active && protectedIds) await this.backups.pruneAutomatic(protectedIds);
    } catch (error) { this.logger.log(`清理暂缓：${error.message}`); }
  }
  async recoveryPending() { return Boolean(await lstat(this.journalFile) || await lstat(this.backups.journal)); }
  async requireNoRecovery() {
    if (await this.recoveryPending()) throw new Error('有未完成的恢复记录，请先重启软件完成恢复');
  }
  async exclusive(task) {
    if (this.busy) throw new Error('正在执行其他操作，请稍候');
    this.update({ busy: true, error: '' });
    this.abortController = new AbortController();
    try { return await task(this.abortController.signal); } catch (error) {
      this.logger.log(error.message);
      this.update({ error: error.message });
      throw error;
    } finally { this.abortController = null; this.update({ busy: false, progress: '' }); }
  }
  async env(extra = {}, { systemNodeFirst = false } = {}) {
    const nodeDir = this.nodeDirectory();
    const env = npmCacheEnvironment(cleanEnvironment(), this.root);
    for (const key of Object.keys(env)) {
      if (/^(https?_proxy|all_proxy|no_proxy|node_use_env_proxy|npm_config_(prefix|proxy|https_proxy|noproxy)|path)$/i.test(key)) delete env[key];
    }
    const originalPath = process.env.Path || process.env.PATH || '';
    const systemNodeDir = systemNodeFirst ? await this.findSystemNodeDirectory() : '';
    const pathParts = systemNodeFirst
      ? [systemNodeDir, originalPath, ...this.gitPaths, nodeDir]
      : [nodeDir, ...this.gitPaths, originalPath];
    const proxy = this.proxyController ? await this.proxyController.url() : this.settings.value.proxy;
    return Object.assign(env, {
      Path: pathParts.filter(Boolean).join(path.delimiter),
      PI_CODING_AGENT_DIR: path.join(this.root, 'agent'),
      npm_config_registry: this.settings.value.registry,
      npm_config_update_notifier: 'false',
      NO_PROXY: 'localhost,127.0.0.1,::1',
      ...(proxy ? { HTTP_PROXY: proxy, HTTPS_PROXY: proxy, NODE_USE_ENV_PROXY: '1', npm_config_proxy: proxy, npm_config_https_proxy: proxy } : {}),
      ...extra,
    });
  }
  downloading(label) {
    return (received, total) => this.update({ progress: `${label} ${total ? Math.round(received / total * 100) + '%' : (received / 1024 ** 2).toFixed(1) + ' MB'}` });
  }
  async ensureNode(signal) {
    if (await exists(this.node())) {
      const version = await run(this.node(), ['--version'], { env: cleanEnvironment(), signal });
      if (version.trim() === `v${NODE.version}` && await exists(this.npm())) return;
      throw new Error('私有 Node.js 运行环境损坏，请删除 tools 中对应版本后重试');
    }
    const stage = path.join(this.root, 'tools', `node-stage-${randomUUID()}`);
    await fs.mkdir(stage, { recursive: true });
    try {
      const archive = path.join(stage, 'node.zip');
      await this.network.download(NODE.url, archive, { sha256: NODE.sha256, signal, progress: this.downloading('首次准备独立 Node.js') });
      this.update({ progress: '解压独立 Node.js（不修改系统环境）' });
      await extractNode(archive, stage);
      await fs.mkdir(path.dirname(this.nodeDirectory()), { recursive: true });
      await fs.rename(path.join(stage, `node-v${NODE.version}-win-x64`), this.nodeDirectory());
    } finally { await fs.rm(stage, { recursive: true, force: true }); }
  }
  async ensureGit(signal) {
    try {
      const { stdout } = await exec('where.exe', ['git.exe'], { windowsHide: true });
      const command = stdout.split(/\r?\n/).find(Boolean);
      if (command) {
        const root = path.dirname(path.dirname(command));
        this.gitPaths = [path.dirname(command), path.join(root, 'bin')];
        return;
      }
    } catch { /* Install a private copy, without modifying the user's Git. */ }
    const target = path.join(this.root, 'tools', 'git');
    if (await exists(path.join(target, 'cmd', 'git.exe'))) {
      this.gitPaths = [path.join(target, 'cmd'), path.join(target, 'bin')];
      return;
    }
    const stage = path.join(this.root, 'tools', `git-stage-${randomUUID()}`);
    await fs.mkdir(stage, { recursive: true });
    try {
      const archive = path.join(stage, 'git.exe');
      await this.network.download(GIT.url, archive, { sha256: GIT.sha256, signal, progress: this.downloading('下载 Git') });
      this.update({ progress: '解压 Git' });
      await run(archive, ['-y', `-o${path.join(stage, 'payload')}`], { logger: this.logger, signal });
      if (!await exists(path.join(stage, 'payload', 'cmd', 'git.exe'))) throw new Error('Git 解压失败');
      await fs.rename(path.join(stage, 'payload'), target);
    } finally { await fs.rm(stage, { recursive: true, force: true }); }
    this.gitPaths = [path.join(target, 'cmd'), path.join(target, 'bin')];
  }
  async checkUpdate() {
    const [version] = compatibleReleases(await this.registryMetadata());
    if (!version) { this.update({ latest: null }); throw new Error('没有兼容的稳定版本'); }
    this.update({ latest: version });
    return { current: this.active?.version || '', latest: version, available: !this.active || this.snapshot().updateAvailable };
  }
  async validate(directory, version) {
    const pkg = await readJson(path.join(directory, 'node_modules', '@agegr', 'pi-web', 'package.json'), null);
    if (!pkg || pkg.name !== '@agegr/pi-web' || pkg.version !== version || !semver.satisfies(NODE.version, pkg.engines.node)) throw new Error('Pi Web 运行包版本或 Node.js 要求不匹配');
    for (const file of ['node_modules/@agegr/pi-web/.next/BUILD_ID', 'node_modules/@agegr/pi-web/bin/pi-web.js', 'node_modules/next/dist/bin/next']) {
      if (!await exists(path.join(directory, file))) throw new Error(`运行包缺少文件：${file}`);
    }
  }
  async versions() {
    const versions = compatibleReleases(await this.registryMetadata())
      .filter(version => !this.active || semver.gte(version, this.active.version)).slice(0, 30);
    if (!versions.length) throw new Error('没有兼容的稳定版本');
    return { current_version: this.active?.version || '', versions, recommended_version: versions[0], min_version: BASELINE };
  }
  async registryMetadata() {
    const registry = this.settings.value.registry;
    if (this.metadataCache?.registry === registry && Date.now() - this.metadataCache.time < 60_000) return this.metadataCache.data;
    const data = await this.network.json(`${registry}/@agegr%2Fpi-web`);
    if (data.name !== '@agegr/pi-web') throw new Error('更新源包名称无效');
    this.metadataCache = { registry, time: Date.now(), data };
    return data;
  }
  async prepareCandidate(directory, version, signal) {
    await writeJson(path.join(directory, 'package.json'), { private: true, dependencies: { '@agegr/pi-web': version } });
    this.update({ progress: `安装 Pi Web ${version}，首次下载可能需要数分钟` });
    // Published Pi Web and node-pty contain their build artifacts. Never ask
    // the user's machine to compile C++ or run arbitrary install scripts.
    await run(this.node(), [this.npm(), '--prefix', directory, 'install', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund', '--save-exact', '--engine-strict'], {
      cwd: directory, env: await this.env(), logger: this.logger, signal,
    });
    await this.validate(directory, version);
    this.update({ progress: '验证原生终端模块' });
    const probe = path.join(this.root, 'terminal-probe.cjs');
    await fs.copyFile(path.join(__dirname, '..', 'terminal-probe.cjs'), probe);
    await run(this.node(), [probe, directory], { cwd: directory, env: await this.env(), signal, logger: this.logger, timeout: 20_000 });
  }
  async install(version = this.active?.version || BASELINE, restoreId = null) {
    return this.exclusive(async signal => {
      await this.requireNoRecovery();
      if (!semver.valid(version) || semver.prerelease(version) || semver.lt(version, BASELINE)) throw new Error('目标版本无效或低于支持版本');
      if (restoreId) {
        const restore = (await this.backups.list()).find(item => item.id === restoreId);
        if (!restore || restore.version !== version) throw new Error('备份与目标版本不匹配');
      } else if (this.active && semver.lt(version, this.active.version)) throw new Error('禁止直接降级，请使用对应版本的数据备份');
      this.update({ progress: '准备运行环境' });
      await this.ensureNode(signal);
      await this.ensureGit(signal);
      const pkg = await this.network.json(`${this.settings.value.registry}/@agegr%2Fpi-web/${version}`, signal);
      if (pkg.name !== '@agegr/pi-web' || pkg.version !== version || !semver.satisfies(NODE.version, pkg.engines?.node || '*') || !pkg.dist?.integrity) throw new Error('版本元数据校验失败');
      const candidate = { slot: randomUUID(), version };
      const directory = this.slotDirectory(candidate.slot);
      await fs.mkdir(directory);
      let pending = false;
      let backup;
      const previous = this.active;
      const wasRunning = this.status === 'running';
      try {
        await this.prepareCandidate(directory, version, signal);
        await this.requireIdle();
        await this.stopInternal();
        this.update({ progress: '备份会话并切换运行包' });
        backup = previous ? await this.backups.create(previous.version, '更新前自动备份', { automatic: true }) : null;
        await writeJson(this.journalFile, { previous, candidate, backupId: backup?.id || null, restoreId });
        pending = true;
        await writeJson(this.activeFile, candidate);
        this.active = candidate;
        if (restoreId) await this.backups.restore(restoreId);
        const settingsFile = path.join(this.root, 'agent', 'settings.json');
        if (!await exists(settingsFile)) await writeJson(settingsFile, { defaultTools: ['read', 'powershell', 'edit', 'write'] });
        this.update({ progress: '启动并检查新版本' });
        await this.startInternal();
        if (restoreId && !wasRunning) await this.stopInternal();
        await fs.unlink(this.journalFile);
      } catch (error) {
        if (pending) {
          await this.stopInternal();
          await this.init();
          if (this.active && wasRunning) await this.startInternal().catch(failure => this.logger.log(`原版本重启失败：${failure.message}`));
        } else if (wasRunning && previous && !this.child) {
          await this.startInternal().catch(failure => this.logger.log(`原版本重启失败：${failure.message}`));
        }
        await this.cleanup({ obsoleteSlot: candidate.slot, protectedIds: pending && backup ? [backup.id, restoreId] : null });
        throw error;
      }
      this.logger.log(`Pi Web ${version} 已就绪`);
      await this.cleanup({ obsoleteSlot: previous?.slot, protectedIds: [backup?.id, restoreId] });
    });
  }
  authHeaders() { return this.password ? { Authorization: 'Basic ' + Buffer.from(`pi:${this.password}`).toString('base64') } : {}; }
  browserUrl() {
    if (this.status !== 'running' || this.busy || !Number.isInteger(this.port) || this.port < 1 || this.port > 65535) throw new Error('请先启动 Pi Web 服务');
    return `http://127.0.0.1:${this.port}/`;
  }
  async configure(next, apply) {
    return this.exclusive(async () => {
      const previous = this.settings.value;
      const restart = next.proxy !== previous.proxy || next.webPassword !== previous.webPassword;
      if (restart) await this.requireIdle();
      const running = restart && this.status === 'running';
      if (running) await this.stopInternal();
      let saved = false;
      try {
        await this.settings.save(next);
        saved = true;
        await apply();
        if (running) await this.startInternal();
      } catch (error) {
        // Restore both the settings and the old running service if applying a
        // proxy/password change fails. Never leave a half-applied password.
        try {
          if (running) await this.stopInternal();
          if (saved) await this.settings.save(previous);
          await apply();
          if (running) await this.startInternal();
        } catch (failure) { this.logger.log(`原设置恢复失败：${failure.message}`); }
        throw error;
      }
    });
  }
  async localApi(endpoint, options = {}) {
    if (!this.port || !endpoint.startsWith('/api/')) throw new Error('服务未运行');
    const response = await fetch(`http://127.0.0.1:${this.port}${endpoint}`, {
      ...options, headers: { ...this.authHeaders(), ...options.headers }, signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`服务接口不可用：HTTP ${response.status}`);
    return response.json();
  }
  async requireIdle() {
    if (this.status !== 'running') return;
    const state = await this.localApi('/api/agent/running');
    if (state.runningSessionIds?.length || state.subagentsActiveSessionIds?.length || state.awaitingInputSessionIds?.length) {
      throw new Error('有会话或子任务正在执行，请先在工作台停止任务后再操作');
    }
  }
  async start() { return this.exclusive(async () => { await this.ensureGit(); await this.startInternal(); }); }
  async startInternal() {
    if (this.child) return;
    if (!this.active) throw new Error('请先安装运行环境');
    await this.validate(this.slotDirectory(), this.active.version);
    this.port = await freePort();
    this.password = this.settings.value.webPassword || '';
    const pkg = path.join(this.slotDirectory(), 'node_modules', '@agegr', 'pi-web');
    // A standalone node.exe cannot resolve files inside Electron's app.asar.
    const bootstrap = path.join(this.root, 'runtime-bootstrap.cjs');
    await fs.copyFile(path.join(__dirname, '..', 'runtime-bootstrap.cjs'), bootstrap);
    const child = spawn(this.node(), [bootstrap], {
      // The server itself is launched with the private Node above. Its
      // descendant terminals should still behave like the user's normal
      // shell, so put a detected system Node first in their inherited PATH.
      cwd: this.slotDirectory(), env: await this.env({
        PI_DESKTOP_PACKAGE: pkg, PI_DESKTOP_PORT: String(this.port),
        PI_WEB_PASSWORD: this.password, PI_WEB_SKIP_VERSION_CHECK: '1', PI_WEB_NO_OPEN: '1',
        PI_WEB_HOSTNAME: '127.0.0.1', NEXT_TELEMETRY_DISABLED: '1', NODE_ENV: 'production',
      }, { systemNodeFirst: true }), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });
    this.child = child;
    this.update({ status: 'starting', error: '', memoryBytes: null });
    child.on('message', message => this.acceptMetrics(child, message));
    child.stdout.on('data', data => this.logger.log(data.toString('utf8')));
    child.stderr.on('data', data => this.logger.log(data.toString('utf8')));
    let spawnError;
    const spawnFailure = new Promise((_, reject) => {
      child.once('error', error => {
        spawnError = error;
        reject(error);
      });
    });
    void spawnFailure.catch(() => {});
    child.once('exit', code => {
      if (this.child !== child) return;
      this.child = null;
      this.update({ status: 'stopped', port: null, memoryBytes: null, error: this.stopping ? '' : `服务已退出 (${code})，请查看日志` });
    });
    const deadline = Date.now() + 120_000;
    try {
      while (Date.now() < deadline) {
        if (spawnError) throw spawnError;
        if (this.child !== child) throw new Error('服务启动失败，请查看日志');
        try {
          const value = await Promise.race([this.localApi('/api/agent/running'), spawnFailure]);
          if (Array.isArray(value.runningSessionIds)) { this.update({ status: 'running', startedAt: Date.now() }); return; }
        } catch (error) {
          if (spawnError) throw spawnError;
          // Server is still initializing.
        }
        await Promise.race([delay(350), spawnFailure]);
      }
      throw new Error('服务启动超时，请查看日志');
    } catch (error) { await this.stopInternal(); throw error; }
  }
  acceptMetrics(child, message) {
    if (this.child === child && this.status !== 'stopped' && message?.type === 'memory' && Number.isSafeInteger(message.rss) && message.rss > 0) {
      this.update({ memoryBytes: message.rss });
    }
  }
  async stopInternal() {
    const child = this.child;
    if (!child) { this.update({ status: 'stopped', port: null, memoryBytes: null }); return; }
    if (child.exitCode !== null || child.signalCode !== null) {
      if (this.child === child) this.child = null;
      this.update({ status: 'stopped', port: null, memoryBytes: null });
      return;
    }
    this.stopping = true;
    try {
      const exited = new Promise(resolve => child.once('exit', resolve));
      if (child.connected) child.send({ type: 'shutdown' }, () => {});
      await Promise.race([exited, delay(18_000)]);
      await killTree(child);
      if (child.exitCode === null && child.signalCode === null) await Promise.race([exited, delay(3000)]);
      if (child.exitCode === null && child.signalCode === null) throw new Error('无法停止后台服务，已保留运行包');
      this.child = null;
      this.update({ status: 'stopped', port: null, memoryBytes: null });
    } finally { this.stopping = false; }
  }
  async stop() { return this.exclusive(async () => { await this.requireIdle(); await this.stopInternal(); }); }
  async restart() { return this.exclusive(async () => { await this.requireIdle(); await this.stopInternal(); await this.startInternal(); }); }
  async backup(label = '手动备份') {
    if (!this.active) throw new Error('请先部署 Pi Web，再创建快照');
    if (typeof label !== 'string' || !label.trim() || label.length > 40) throw new Error('快照名称需为 1–40 个字符');
    return this.exclusive(async () => {
      await this.requireIdle();
      const running = this.status === 'running';
      await this.stopInternal();
      try { return await this.backups.create(this.active?.version || '', label.trim()); }
      finally { if (running) await this.startInternal(); }
    });
  }
  async restore(id) {
    const item = (await this.backups.list()).find(item => item.id === id);
    if (!item) throw new Error('备份不存在');
    // A snapshot is a data+version pair. Reinstall its exact runtime instead of
    // forcing older session data into an arbitrary newer Pi SDK.
    if (item.version !== this.active?.version) return this.install(item.version, id);
    return this.exclusive(async () => {
      await this.requireNoRecovery();
      await this.requireIdle();
      const running = this.status === 'running';
      await this.stopInternal();
      const previous = this.active;
      let pending = false;
      let safety;
      try {
        safety = await this.backups.create(previous.version, '还原前自动备份', { automatic: true });
        await writeJson(this.journalFile, { previous, candidate: previous, backupId: safety.id, restoreId: id });
        pending = true;
        await this.backups.restore(id);
        if (running) await this.startInternal();
        await fs.unlink(this.journalFile);
      } catch (error) {
        await this.stopInternal();
        if (pending) await this.init();
        if (running) await this.startInternal();
        if (pending) await this.cleanup({ protectedIds: [safety.id, id] });
        throw error;
      }
      await this.cleanup({ protectedIds: [safety.id, id] });
    });
  }
  async shutdown() {
    this.abortController?.abort();
    // Wait for an installation to finish rollback before stopping its server.
    const deadline = Date.now() + 30_000;
    while (this.busy && Date.now() < deadline) await delay(100);
    if (this.busy) throw new Error('维护任务尚未完成，请稍后退出');
    await this.stopInternal();
  }
}

module.exports = { Runtime, NODE, BASELINE, GIT, extractNode, freePort };
