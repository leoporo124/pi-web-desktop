'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const tar = require('tar');
const { writeJson, readJson, within, safeArchivePath, validateSlot } = require('../src/lib/files.cjs');
const { Settings, DEFAULTS, validateSettings } = require('../src/lib/settings.cjs');
const { redact } = require('../src/lib/logger.cjs');
const { secureUrl } = require('../src/lib/network.cjs');
const { Backups, hashFile } = require('../src/lib/backups.cjs');
const { Runtime } = require('../src/lib/runtime.cjs');
const { cleanEnvironment } = require('../src/lib/processes.cjs');

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'pi-desktop-test-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return directory;
}
const logger = { log() {} };

test('settings accept only HTTPS trusted feeds and HTTP proxy endpoints', () => {
  assert.deepEqual(validateSettings(DEFAULTS), DEFAULTS);
  for (const registry of ['http://registry.npmjs.org', 'https://user:pass@example.com', 'file:///C:/tmp', 'https://example.com/?token=x']) {
    assert.throws(() => validateSettings({ ...DEFAULTS, registry }));
  }
  for (const proxy of ['socks5://127.0.0.1:7890', 'http://127.0.0.1:7890/path', 'javascript:alert(1)']) {
    assert.throws(() => validateSettings({ ...DEFAULTS, proxy }));
  }
  assert.equal(validateSettings({ ...DEFAULTS, proxy: 'http://127.0.0.1:7890/' }).proxy, 'http://127.0.0.1:7890');
  assert.throws(() => validateSettings({ ...DEFAULTS, updateFeed: 'http://untrusted.invalid' }));
});

test('settings and atomic JSON preserve previous content if validation fails', async t => {
  const root = await fixture(t);
  const settings = new Settings(path.join(root, 'settings.json'));
  await settings.load();
  await settings.save({ ...DEFAULTS, closeToTray: false });
  await assert.rejects(settings.save({ ...DEFAULTS, registry: 'http://invalid' }));
  assert.equal((await readJson(settings.file)).closeToTray, false);
  assert.deepEqual((await fs.readdir(root)).sort(), ['settings.json']);
});

test('notification switch defaults on for old settings and persists without runtime restart', async t => {
  const root = await fixture(t);
  const settings = new Settings(path.join(root, 'settings.json'));
  const { notificationsEnabled, ...old } = DEFAULTS;
  await writeJson(settings.file, old);
  await settings.load();
  assert.equal(settings.value.notificationsEnabled, true);
  assert.throws(() => validateSettings({ ...DEFAULTS, notificationsEnabled: 'false' }), /开关/);
  const runtime = new Runtime({ root, logger, settings });
  runtime.status = 'running';
  runtime.requireIdle = runtime.stopInternal = runtime.startInternal = () => { throw new Error('Notification switch must not restart/check tasks'); };
  await runtime.configure({ ...settings.value, notificationsEnabled: false }, async () => {});
  await settings.load();
  assert.equal(settings.snapshot().notificationsEnabled, false);
  assert.equal(runtime.status, 'running');
});

test('archive and runtime paths reject traversal, device names, ADS and ambiguous paths', () => {
  for (const name of ['/etc/passwd', '../agent', 'agent/../outside', 'agent\\secret', 'C:/data', 'agent/file:ads', 'agent/NUL.txt', 'agent/COM1', 'agent/file.', 'agent/file ']) {
    assert.equal(safeArchivePath(name), false, name);
  }
  assert.equal(safeArchivePath('agent/sessions/中文.jsonl'), true);
  assert.throws(() => validateSlot('../outside'));
  assert.equal(validateSlot(randomUUID()).length, 36);
  assert.equal(within('C:/data', 'C:/data-other/secret'), false);
  assert.equal(within('C:/data', 'C:/data/agent/file'), true);
});

test('logs redact credentials and API keys', () => {
  const value = redact('https://name:secret@example.com password=bad api_key=abc Authorization: Bearer xyz sk-abcdefghijklmnopqrst');
  for (const secret of ['secret', 'bad', 'abc', 'xyz', 'sk-abcdefghijklmnopqrst']) assert.ok(!value.includes(secret), secret);
});

test('downloads reject insecure or credential-bearing locations', () => {
  for (const url of ['http://example.com/a', 'file:///a', 'https://name:secret@example.com']) assert.throws(() => secureUrl(url));
  assert.equal(secureUrl('https://example.com/a').hostname, 'example.com');
});

test('child environments remove Electron and compiler overrides', () => {
  const saved = process.env.ELECTRON_RUN_AS_NODE;
  process.env.ELECTRON_RUN_AS_NODE = '1';
  try { assert.equal(cleanEnvironment().ELECTRON_RUN_AS_NODE, undefined); }
  finally { if (saved === undefined) delete process.env.ELECTRON_RUN_AS_NODE; else process.env.ELECTRON_RUN_AS_NODE = saved; }
});

test('runtime spawn failure clears the failed child without waiting for an exit event', async t => {
  const root = await fixture(t);
  const runtime = new Runtime({ root, settings: { value: DEFAULTS }, logger });
  runtime.active = { slot: randomUUID(), version: '0.17.0' };
  await fs.mkdir(runtime.slotDirectory(), { recursive: true });
  runtime.validate = async () => {};
  runtime.node = () => path.join(root, 'missing-node.exe');

  const startedAt = Date.now();
  await assert.rejects(runtime.startInternal(), error => error.code === 'ENOENT');
  assert.ok(Date.now() - startedAt < 5000, 'spawn errors should return without waiting for the shutdown timeout');
  assert.equal(runtime.child, null);
  assert.equal(runtime.status, 'stopped');
  assert.equal(runtime.port, null);
});

test('backup round trip preserves sessions and excludes dependency caches', async t => {
  const root = await fixture(t);
  await fs.mkdir(path.join(root, 'agent', 'sessions'), { recursive: true });
  await fs.mkdir(path.join(root, 'agent', 'npm', 'node_modules'), { recursive: true });
  await fs.writeFile(path.join(root, 'agent', 'sessions', '中文.jsonl'), 'session-before');
  await fs.writeFile(path.join(root, 'agent', 'npm', 'node_modules', 'ignore.txt'), 'excluded');
  await fs.writeFile(path.join(root, 'project.txt'), 'not-backed-up');
  const backups = new Backups(root, logger);
  const item = await backups.create('0.17.0');
  assert.equal((await backups.list()).length, 1);
  await fs.writeFile(path.join(root, 'agent', 'sessions', '中文.jsonl'), 'changed');
  await backups.restore(item.id);
  assert.equal(await fs.readFile(path.join(root, 'agent', 'sessions', '中文.jsonl'), 'utf8'), 'session-before');
  await assert.rejects(fs.access(path.join(root, 'agent', 'npm')), { code: 'ENOENT' });
  assert.equal(await fs.readFile(path.join(root, 'project.txt'), 'utf8'), 'not-backed-up');
  await backups.remove(item.id);
  assert.equal((await backups.list()).length, 0);
});

test('corrupt backups never replace existing data', async t => {
  const root = await fixture(t);
  const backups = new Backups(root, logger);
  await fs.mkdir(path.join(root, 'agent'));
  await fs.writeFile(path.join(root, 'agent', 'settings.json'), 'safe');
  const item = await backups.create('0.17.0');
  await fs.appendFile(backups.item(item.id).archive, 'corrupt');
  await assert.rejects(backups.restore(item.id), /校验失败/);
  assert.equal(await fs.readFile(path.join(root, 'agent', 'settings.json'), 'utf8'), 'safe');
});

test('snapshot creation enforces the restore limit on original files, before publishing', async t => {
  const root = await fixture(t);
  const backups = new Backups(root, logger, { maxExpandedBytes: 4096 });
  await fs.mkdir(backups.agent);
  await fs.writeFile(path.join(backups.agent, 'first.txt'), 'a'.repeat(2048));
  const second = path.join(backups.agent, 'second.txt');
  await fs.writeFile(second, 'b'.repeat(2048));
  const valid = await backups.create('0.17.0');
  await backups.restore(valid.id);
  await fs.appendFile(second, 'b');
  await assert.rejects(backups.create('0.17.0'), /超过还原上限/);
  assert.deepEqual((await backups.list()).map(item => item.id), [valid.id]);
  assert.equal((await fs.readdir(backups.directory)).length, 2);
});

test('failed archive deletion keeps the snapshot visible and retryable', async t => {
  const backups = new Backups(await fixture(t), logger);
  const item = await backups.create('0.17.0');
  const remove = fs.rm;
  const locked = t.mock.method(fs, 'rm', async (file, ...args) => {
    if (file === backups.item(item.id).archive) throw Object.assign(new Error('locked'), { code: 'EBUSY' });
    return remove(file, ...args);
  });
  await assert.rejects(backups.remove(item.id), { code: 'EBUSY' });
  assert.deepEqual((await backups.list()).map(item => item.id), [item.id]);
  locked.mock.restore();
  await backups.remove(item.id);
  assert.deepEqual(await fs.readdir(backups.directory), []);
});

test('unexpected archive roots are rejected before data replacement', async t => {
  const root = await fixture(t);
  const backups = new Backups(root, logger);
  await fs.mkdir(path.join(root, 'agent'));
  await fs.writeFile(path.join(root, 'agent', 'settings.json'), 'safe');
  await fs.writeFile(path.join(root, 'outside.txt'), 'unsafe root');
  const item = await backups.create('0.17.0');
  const files = backups.item(item.id);
  await tar.c({ cwd: root, file: files.archive, gzip: true }, ['outside.txt']);
  await writeJson(files.meta, { ...item, sha256: await hashFile(files.archive) });
  await assert.rejects(backups.restore(item.id), /不安全/);
  assert.equal(await fs.readFile(path.join(root, 'agent', 'settings.json'), 'utf8'), 'safe');
});

test('interrupted data restore rolls back before startup', async t => {
  const root = await fixture(t);
  const backups = new Backups(root, logger);
  const token = randomUUID();
  await fs.mkdir(path.join(root, `agent-previous-${token}`));
  await fs.writeFile(path.join(root, `agent-previous-${token}`, 'settings.json'), 'previous');
  await fs.mkdir(path.join(root, 'agent'));
  await fs.writeFile(path.join(root, 'agent', 'settings.json'), 'partial-new');
  await writeJson(backups.journal, { token, phase: 'switching' });
  await backups.recover();
  assert.equal(await fs.readFile(path.join(root, 'agent', 'settings.json'), 'utf8'), 'previous');
  await assert.rejects(fs.access(backups.journal), { code: 'ENOENT' });
});

test('interrupted runtime activation restores both the old slot and data', async t => {
  const root = await fixture(t);
  const backups = new Backups(root, logger);
  await fs.mkdir(path.join(root, 'agent'));
  await fs.writeFile(path.join(root, 'agent', 'settings.json'), 'old-data');
  const item = await backups.create('0.17.0');
  const previous = { slot: randomUUID(), version: '0.17.0' };
  await writeJson(path.join(root, 'upgrade.json'), { previous, candidate: { slot: randomUUID(), version: '0.18.0' }, backupId: item.id });
  await fs.writeFile(path.join(root, 'agent', 'settings.json'), 'migrated');
  const runtime = new Runtime({ root, backups, settings: { value: DEFAULTS }, network: {}, logger });
  runtime.validate = async () => {};
  await runtime.init();
  assert.deepEqual(runtime.active, previous);
  assert.equal(await fs.readFile(path.join(root, 'agent', 'settings.json'), 'utf8'), 'old-data');
});

test('maintenance refuses active sessions, including subagents and dialogs', async () => {
  const runtime = new Runtime({ root: 'unused', logger });
  runtime.status = 'running';
  for (const state of [{ runningSessionIds: ['one'] }, { subagentsActiveSessionIds: ['two'] }, { awaitingInputSessionIds: ['three'] }]) {
    runtime.localApi = async () => state;
    await assert.rejects(runtime.requireIdle(), /正在执行/);
  }
  runtime.localApi = async () => ({ runningSessionIds: [], subagentsActiveSessionIds: [], awaitingInputSessionIds: [] });
  await runtime.requireIdle();
});

test('maintenance lock is released after failure', async () => {
  const runtime = new Runtime({ root: 'unused', logger });
  await assert.rejects(runtime.exclusive(async () => { throw new Error('expected failure'); }));
  assert.equal(runtime.busy, false);
  assert.equal(runtime.error, 'expected failure');
  assert.equal(await runtime.exclusive(async () => 'ok'), 'ok');
});

test('runtime metrics use server RSS, reject stale children and clear when stopped', async () => {
  const runtime = new Runtime({ root: 'unused', logger });
  const child = {};
  runtime.child = child;
  runtime.status = 'running';
  runtime.acceptMetrics({}, { type: 'memory', rss: 999 });
  assert.equal(runtime.snapshot().memoryBytes, null);
  runtime.acceptMetrics(child, { type: 'memory', rss: 12345678 });
  assert.equal(runtime.snapshot().memoryBytes, 12345678);
  for (const rss of [-1, 0, Infinity, '123', NaN]) runtime.acceptMetrics(child, { type: 'memory', rss });
  assert.equal(runtime.snapshot().memoryBytes, 12345678);
  runtime.child = null;
  await runtime.stopInternal();
  assert.equal(runtime.snapshot().memoryBytes, null);
  runtime.acceptMetrics(child, { type: 'memory', rss: 999 });
  assert.equal(runtime.snapshot().memoryBytes, null);
});
