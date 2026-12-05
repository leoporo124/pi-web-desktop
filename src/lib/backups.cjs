'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const crypto = require('node:crypto');
const { createReadStream } = require('node:fs');
const semver = require('semver');
const tar = require('tar');
const { exists, readJson, lstat, readJournal, writeJson, safeArchivePath, UUID_V4 } = require('./files.cjs');

const MAX_ENTRIES = 100_000;
const MAX_EXPANDED_BYTES = 4 * 1024 ** 3;

async function hashFile(file) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

class Backups {
  constructor(root, logger, { maxExpandedBytes = MAX_EXPANDED_BYTES } = {}) {
    this.root = root;
    this.agent = path.join(root, 'agent');
    this.directory = path.join(root, 'backups');
    this.journal = path.join(root, 'restore.json');
    this.logger = logger;
    this.maxExpandedBytes = maxExpandedBytes;
  }
  item(id) {
    if (!/^[a-f0-9-]{36}$/.test(id || '')) throw new Error('备份标识无效');
    return { archive: path.join(this.directory, `${id}.tar.gz`), meta: path.join(this.directory, `${id}.json`) };
  }
  async list() {
    await fs.mkdir(this.directory, { recursive: true });
    const items = [];
    for (const name of await fs.readdir(this.directory)) {
      if (!/^[a-f0-9-]{36}\.json$/.test(name)) continue;
      try {
        const meta = await readJson(path.join(this.directory, name), null);
        if (meta && meta.id === name.slice(0, -5) && await exists(this.item(meta.id).archive)) items.push(meta);
      } catch (error) { this.logger.log(`忽略无法读取的备份记录：${name} (${error.message})`); }
    }
    return items.sort((a, b) => b.createdAt - a.createdAt);
  }
  async create(version, label = '手动备份', { automatic = false } = {}) {
    const id = randomUUID();
    const { archive, meta } = this.item(id);
    await fs.mkdir(this.directory, { recursive: true });
    await fs.mkdir(this.agent, { recursive: true });
    const temp = archive + '.tmp';
    let count = 0;
    let expanded = 0;
    let invalid;
    try {
      await tar.c({
        cwd: this.root, file: temp, gzip: true, portable: true, noMtime: false,
        onWriteEntry: entry => { if (entry.type === 'Link') invalid = '备份包含重复的硬链接，无法安全还原'; },
        filter: (name, entry) => {
          if (invalid) return false;
          const relative = name.replace(/\\/g, '/');
          if (!safeArchivePath(relative.replace(/\/$/, ''))) { invalid = '备份中存在不安全的文件名'; return false; }
          if (entry.isSymbolicLink() || !entry.isDirectory() && !entry.isFile()) return false;
          if (relative.split('/').some(part => ['node_modules', '.git', 'cache', 'npm', 'logs', '.pi-web-runs'].includes(part))) return false;
          if (++count > MAX_ENTRIES) { invalid = '备份文件过多'; return false; }
          if (entry.isFile()) expanded += entry.size;
          if (expanded > this.maxExpandedBytes) { invalid = '备份原始数据超过还原上限，请先清理会话附件'; return false; }
          return true;
        },
      }, ['agent']);
      if (invalid) throw new Error(invalid);
      const stats = await fs.stat(temp);
      if (stats.size > 2 * 1024 ** 3) throw new Error('备份超过 2 GB，请先清理会话附件');
      const value = { id, createdAt: Date.now(), version, label, bytes: stats.size, sha256: await hashFile(temp), format: 1 };
      if (automatic) value.automatic = true;
      await fs.rename(temp, archive);
      try { await writeJson(meta, value); }
      catch (error) { await fs.rm(archive, { force: true }); throw error; }
      this.logger.log(`备份已创建：${label}`);
      return value;
    } finally { await fs.rm(temp, { force: true }).catch(() => {}); }
  }
  async pruneAutomatic(protectedIds = []) {
    if (!(await lstat(this.directory))?.isDirectory()) return;
    const items = [];
    for (const name of await fs.readdir(this.directory)) {
      const id = name.slice(0, -5);
      if (!name.endsWith('.json') || !UUID_V4.test(id)) continue;
      try {
        const { meta, archive } = this.item(id);
        const stat = await lstat(meta);
        if (!stat?.isFile() || stat.size > 4096) continue;
        const value = await readJson(meta, null);
        if (value?.id !== id || value.format !== 1 || value.automatic !== true || !semver.valid(value.version) ||
            !Number.isSafeInteger(value.createdAt) || value.createdAt <= 0 || !/^[a-f0-9]{64}$/.test(value.sha256 || '')) continue;
        const archiveStat = await lstat(archive);
        if (archiveStat?.isFile() && archiveStat.size > 0 && archiveStat.size === value.bytes) items.push(value);
      } catch (error) { this.logger.log(`忽略无法读取的备份记录：${name} (${error.message})`); }
    }
    // A requested automatic restore target can be older than the usual cutoff.
    const protectedSet = new Set(protectedIds);
    let remaining = Math.max(0, 2 - items.filter(item => protectedSet.has(item.id)).length);
    for (const item of items.sort((a, b) => b.createdAt - a.createdAt)) {
      if (protectedSet.has(item.id)) continue;
      if (remaining > 0) { remaining--; continue; }
      try {
        const { archive, meta } = this.item(item.id);
        if (!(await lstat(meta))?.isFile() || !(await lstat(archive))?.isFile()) continue;
        // Delete the archive first so a locked archive can be retried next time.
        await fs.unlink(archive);
        await fs.unlink(meta);
      } catch (error) { this.logger.log(`旧自动快照暂未清理：${error.message}`); }
    }
  }
  async recover() {
    const journal = await readJournal(this.journal);
    if (!journal) return;
    if (!/^[a-f0-9-]{36}$/.test(journal.token || '') || !['switching', 'committed'].includes(journal.phase)) throw new Error('恢复记录无效，请保留数据并联系维护者');
    const previous = path.join(this.root, `agent-previous-${journal.token}`);
    const stage = path.join(this.root, `restore-${journal.token}`);
    if (journal.phase !== 'committed' && await exists(previous)) {
      await fs.rm(this.agent, { recursive: true, force: true });
      await fs.rename(previous, this.agent);
      this.logger.log('已恢复中断的备份还原');
    }
    await fs.rm(previous, { recursive: true, force: true });
    await fs.rm(stage, { recursive: true, force: true });
    await fs.rm(this.journal, { force: true });
  }
  async restore(id) {
    await this.recover();
    const item = this.item(id);
    const meta = await readJson(item.meta, null);
    if (!meta || meta.format !== 1 || meta.id !== id || await hashFile(item.archive) !== meta.sha256) throw new Error('备份校验失败，未改动现有数据');
    const token = randomUUID();
    const stage = path.join(this.root, `restore-${token}`);
    const previous = path.join(this.root, `agent-previous-${token}`);
    await fs.mkdir(stage);
    let expanded = 0;
    let entries = 0;
    let invalid;
    const seen = new Set();
    try {
      await tar.x({
        file: item.archive, cwd: stage, strict: true, preservePaths: false,
        filter: (name, entry) => {
          const normalized = name.replace(/\/$/, '');
          const key = normalized.toLowerCase();
          if (!safeArchivePath(normalized) || normalized !== 'agent' && !normalized.startsWith('agent/') || !['File', 'Directory'].includes(entry.type) || seen.has(key)) {
            invalid = '备份内容不安全，已拒绝还原';
            return false;
          }
          seen.add(key);
          expanded += entry.size;
          if (++entries > MAX_ENTRIES || expanded > this.maxExpandedBytes) { invalid = '备份内容超过安全限制'; return false; }
          return true;
        },
      });
      if (invalid) throw new Error(invalid);
      if (!await exists(path.join(stage, 'agent'))) throw new Error('备份缺少会话目录');
      await writeJson(this.journal, { token, phase: 'switching' });
      if (await exists(this.agent)) await fs.rename(this.agent, previous);
      await fs.rename(path.join(stage, 'agent'), this.agent);
      await writeJson(this.journal, { token, phase: 'committed' });
      await this.recover();
      this.logger.log('备份已还原');
    } catch (error) {
      await this.recover();
      throw error;
    } finally { await fs.rm(stage, { recursive: true, force: true }); }
    return meta;
  }
  async remove(id) {
    const item = this.item(id);
    await fs.rm(item.archive, { force: true });
    await fs.rm(item.meta, { force: true });
  }
}

module.exports = { Backups, hashFile };
