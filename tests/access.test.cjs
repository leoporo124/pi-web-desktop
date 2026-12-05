'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Settings, DEFAULTS, validateSettings } = require('../src/lib/settings.cjs');
const { Runtime } = require('../src/lib/runtime.cjs');

test('optional access password accepts empty and preserves exact spaces and Unicode', () => {
  const { webPassword, ...legacy } = DEFAULTS;
  assert.equal(validateSettings(legacy).webPassword, '');
  for (const value of ['', '  exact 密码  ', 'a'.repeat(256)]) assert.equal(validateSettings({ ...DEFAULTS, webPassword: value }).webPassword, value);
  for (const value of [null, 123, {}, 'a\nb', 'a\0b', 'a'.repeat(257)]) assert.throws(() => validateSettings({ ...DEFAULTS, webPassword: value }), /访问密码/);
});

test('legacy settings migrate without password; protected passwords persist, never enter snapshots', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pi-access-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'settings.json');
  await fs.writeFile(file, JSON.stringify({ registry: DEFAULTS.registry, proxy: '', updateFeed: '', closeToTray: false }));
  // Deterministic fake key store; real Windows DPAPI is exercised by the smoke.
  const vault = new Map();
  const storage = { encrypt: value => { vault.set('opaque-test-ciphertext', value); return 'opaque-test-ciphertext'; }, decrypt: value => vault.get(value) };
  const settings = new Settings(file, storage);
  await settings.load();
  assert.equal(settings.value.webPassword, '');
  assert.equal(settings.value.closeToTray, false);
  await settings.save({ ...settings.value, webPassword: 'synthetic test password' });
  assert.equal(settings.snapshot().webPasswordSet, true);
  assert.equal(Object.hasOwn(settings.snapshot(), 'webPassword'), false);
  assert.ok(!(await fs.readFile(file, 'utf8')).includes('synthetic test password'));
  const reloaded = new Settings(file, storage);
  await reloaded.load();
  assert.equal(reloaded.value.webPassword, 'synthetic test password');
  await reloaded.save({ ...reloaded.value, webPassword: '' });
  assert.equal(reloaded.snapshot().webPasswordSet, false);
  assert.equal(JSON.parse(await fs.readFile(file, 'utf8')).webPasswordEncrypted, '');
});

test('unavailable password protection cannot replace previously saved settings', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pi-access-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const settings = new Settings(path.join(root, 'settings.json'), { encrypt() { throw new Error('protection unavailable'); } });
  await settings.save(DEFAULTS);
  const previous = await fs.readFile(settings.file, 'utf8');
  await assert.rejects(settings.save({ ...DEFAULTS, webPassword: 'synthetic' }), /unavailable/);
  assert.equal(await fs.readFile(settings.file, 'utf8'), previous);
  assert.equal(settings.value.webPassword, '');
});

function fixture() {
  const events = [];
  const settings = { value: { ...DEFAULTS }, async save(value) { events.push('save'); this.value = { ...value }; } };
  const runtime = new Runtime({ root: 'unused', settings, logger: { log() {} } });
  runtime.status = 'running';
  runtime.requireIdle = async () => { events.push('idle'); };
  runtime.stopInternal = async () => { events.push('stop'); runtime.status = 'stopped'; };
  runtime.startInternal = async () => { events.push('start'); runtime.status = 'running'; runtime.password = settings.value.webPassword; };
  const apply = async () => { events.push('apply'); };
  return { runtime, settings, events, apply };
}

test('setting, changing and clearing password restart idle runtime with serialized maintenance', async () => {
  const { runtime, settings, events, apply } = fixture();
  for (const webPassword of ['first', 'second', '']) {
    events.length = 0;
    await runtime.configure({ ...settings.value, webPassword }, apply);
    assert.deepEqual(events, ['idle', 'stop', 'save', 'apply', 'start']);
    assert.equal(runtime.password, webPassword);
    assert.equal(runtime.busy, false);
  }
});

test('busy task refuses password update without saving or stopping the service', async () => {
  const { runtime, settings, events, apply } = fixture();
  runtime.requireIdle = async () => { throw new Error('有会话正在执行'); };
  await assert.rejects(runtime.configure({ ...settings.value, webPassword: 'new' }, apply), /正在执行/);
  assert.deepEqual(events, []);
  assert.equal(settings.value.webPassword, '');
  assert.equal(runtime.status, 'running');
  assert.equal(runtime.busy, false);
});

test('failed settings activation restores previous settings and restarts previous service', async () => {
  const { runtime, settings, events, apply } = fixture();
  const start = runtime.startInternal;
  runtime.startInternal = async () => { if (settings.value.webPassword) throw new Error('injected start failure'); await start(); };
  await assert.rejects(runtime.configure({ ...settings.value, webPassword: 'new' }, apply), /injected/);
  assert.equal(settings.value.webPassword, '');
  assert.equal(runtime.status, 'running');
  assert.equal(runtime.busy, false);
  assert.deepEqual(events, ['idle', 'stop', 'save', 'apply', 'stop', 'save', 'apply', 'start']);
});

test('unrelated settings do not restart; stopped runtime stays stopped on password save', async () => {
  const { runtime, settings, events, apply } = fixture();
  await runtime.configure({ ...settings.value, closeToTray: false }, apply);
  assert.deepEqual(events, ['save', 'apply']);
  events.length = 0;
  runtime.status = 'stopped';
  await runtime.configure({ ...settings.value, webPassword: 'new' }, apply);
  assert.deepEqual(events, ['idle', 'save', 'apply']);
  assert.equal(runtime.status, 'stopped');
});

test('browser URL is only a ready loopback root without credentials; API auth is optional', () => {
  const { runtime } = fixture();
  for (const port of [null, 0, -1, '12345', 65536]) { runtime.port = port; assert.throws(() => runtime.browserUrl()); }
  runtime.port = 12345;
  runtime.password = '';
  assert.equal(runtime.browserUrl(), 'http://127.0.0.1:12345/');
  assert.deepEqual(runtime.authHeaders(), {});
  runtime.password = 'exact 密码';
  assert.equal(Buffer.from(runtime.authHeaders().Authorization.slice(6), 'base64').toString(), 'pi:exact 密码');
  runtime.busy = true;
  assert.throws(() => runtime.browserUrl());
  runtime.busy = false;
  runtime.status = 'stopped';
  assert.throws(() => runtime.browserUrl());
});
