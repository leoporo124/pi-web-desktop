'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DesktopUpdates } = require('../src/lib/desktop-updates.cjs');
const { Runtime } = require('../src/lib/runtime.cjs');
const { Settings, DEFAULTS } = require('../src/lib/settings.cjs');
const { DEFAULT_UPDATE_FEED, OLD_DEFAULT_UPDATE_FEED } = require('../src/lib/release-source.cjs');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { writeJson } = require('../src/lib/files.cjs');

test('desktop updates use the project feed but never claim a dev build is updatable', async () => {
  const updates = new DesktopUpdates({ settings: { value: { updateFeed: '' } }, app: { isPackaged: false } });
  assert.equal(updates.snapshot().configured, true);
  assert.equal(DEFAULTS.updateFeed, DEFAULT_UPDATE_FEED);
  assert.equal(DEFAULT_UPDATE_FEED, 'https://raw.githubusercontent.com/leoporo124/pi-web-desktop/main/updates');
  await assert.rejects(updates.check(), /已安装/);
  assert.equal(updates.state.status, 'error');
  updates.settings.value.updateFeed = 'https://example.com/releases';
  await assert.rejects(updates.check(), /已安装/);
});

test('empty and former default feeds adopt the new project feed while custom feeds remain unchanged', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pi-update-settings-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'settings.json');
  const settings = new Settings(file);
  const custom = 'https://example.com/releases/';
  for (const updateFeed of ['', '  ', undefined, OLD_DEFAULT_UPDATE_FEED, `${OLD_DEFAULT_UPDATE_FEED}/`, custom]) {
    const stored = { ...DEFAULTS, closeToTray: false, notificationsEnabled: false, proxy: 'http://127.0.0.1:7890', updateFeed };
    await writeJson(file, stored);
    await settings.load();
    assert.equal(settings.value.updateFeed, updateFeed === custom ? 'https://example.com/releases' : DEFAULT_UPDATE_FEED);
    assert.equal(settings.value.closeToTray, false);
    assert.equal(settings.value.notificationsEnabled, false);
    assert.equal(settings.value.proxy, stored.proxy);
    assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), JSON.parse(JSON.stringify(stored)), 'Loading must not rewrite user settings');
  }
});

test('release metadata pins the GitHub installer version and checksums without requiring extra assets', async t => {
  const { createHash } = require('node:crypto');
  const generate = require('../scripts/update-metadata.cjs');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pi-update-manifest-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const installer = path.join(root, 'Pi-Web-1.2.3-windows-x64-setup.exe');
  const data = Buffer.from('synthetic installer data');
  await fs.writeFile(installer, data);
  await generate({ artifactPaths: [installer], configuration: { extraMetadata: { version: '1.2.3' } } });
  const manifest = await fs.readFile(path.join(root, 'github-latest.yml'), 'utf8');
  const url = 'https://github.com/leoporo124/pi-web-desktop/releases/download/v1.2.3/Pi-Web-1.2.3-windows-x64-setup.exe';
  assert.equal(JSON.parse(/^path: (.+)$/m.exec(manifest)[1]), url);
  assert.ok(manifest.includes(`  - url: ${JSON.stringify(url)}`));
  assert.ok(manifest.includes(`sha512: ${createHash('sha512').update(data).digest('base64')}`));
  assert.ok(manifest.includes(`size: ${data.length}`));
  assert.ok(!manifest.includes('blockmap'));
  assert.ok((await fs.readFile(path.join(root, 'latest.yml'), 'utf8')).includes('path: "Pi-Web-1.2.3-windows-x64-setup.exe"'));
});

test('desktop updates use full downloads and compact settings retain all three actions', async () => {
  const source = await fs.readFile(path.join(__dirname, '../src/lib/desktop-updates.cjs'), 'utf8');
  assert.ok(source.includes('updater.disableDifferentialDownload = true'));
  assert.ok(source.includes('updater.autoDownload = false'));
  assert.ok(source.includes('updater.autoInstallOnAppQuit = false'));
  const view = await fs.readFile(path.join(__dirname, '../frontend/src/views/Settings.vue'), 'utf8');
  assert.ok(!view.includes('config.updateFeed'));
  for (const action of ['check-desktop-update', 'download-desktop-update', 'install-desktop-update']) assert.ok(view.includes(action));
});

test('real updater wiring preserves default/custom sources, progress, failure and retry states', async () => {
  const { EventEmitter } = require('node:events');
  const created = [];
  const createUpdater = options => {
    const fake = new EventEmitter();
    fake.checkForUpdates = async () => {
      fake.emit('checking-for-update');
      if (fake.fail) { const error = new Error('network fixture'); fake.emit('error', error); throw error; }
      fake.emit('update-available', { version: '0.2.0' });
    };
    fake.downloadUpdate = async () => {
      fake.emit('download-progress', { percent: 41.8 });
      fake.emit('update-downloaded', { version: '0.2.0' });
    };
    created.push({ options, fake });
    return fake;
  };
  const updates = new DesktopUpdates({ settings: { value: { updateFeed: '' } }, app: { isPackaged: true }, logger: { log() {} }, createUpdater });
  const states = [];
  updates.on('state', state => states.push(state));
  await updates.check();
  assert.deepEqual(created[0].options, { provider: 'generic', url: DEFAULT_UPDATE_FEED });
  assert.equal(updates.state.status, 'available');
  assert.equal(created[0].fake.autoDownload, false);
  assert.equal(created[0].fake.autoInstallOnAppQuit, false);
  assert.equal(created[0].fake.disableDifferentialDownload, true);
  await updates.download();
  assert.ok(states.some(state => state.status === 'downloading' && state.progress === 42));
  assert.equal(updates.state.status, 'downloaded');
  updates.settings.value.updateFeed = 'https://example.com/custom';
  updates.reset();
  assert.equal(created[0].fake.eventNames().length, 0);
  updates.getUpdater().fail = true;
  await assert.rejects(updates.check(), /network fixture/);
  assert.equal(updates.state.status, 'error');
  assert.equal(updates.state.error, 'network fixture');
  created[1].fake.fail = false;
  await updates.check();
  assert.equal(updates.state.status, 'available');
  assert.equal(updates.state.error, '');
  assert.equal(created[1].options.url, 'https://example.com/custom');
  updates.update({ status: 'downloading' });
  assert.throws(() => updates.reset(), /正在下载/);
  await assert.rejects(updates.check(), /正在进行/);
  await assert.rejects(updates.download(), /请先检查/);
});

test('desktop installer delegates to the shared guarded quit flow only after download', async () => {
  const events = [];
  const updates = new DesktopUpdates({ installUpdate: async install => { events.push('guarded-quit'); install(); return true; } });
  updates.getUpdater = () => ({ quitAndInstall: (...args) => { assert.deepEqual(args, [false, true]); events.push('install'); } });
  await assert.rejects(updates.install(), /请先下载/);
  assert.deepEqual(events, []);
  updates.state.status = 'downloaded';
  assert.equal(await updates.install(), true);
  assert.deepEqual(events, ['guarded-quit', 'install']);
});

test('cancelled or refused shared quit does not launch the installer', async () => {
  const updates = new DesktopUpdates({ installUpdate: async () => false });
  updates.getUpdater = () => ({ quitAndInstall: () => assert.fail('Installer must not run') });
  updates.state.status = 'downloaded';
  assert.equal(await updates.install(), false);
  updates.installUpdate = async () => { throw new Error('active task'); };
  await assert.rejects(updates.install(), /active task/);
  assert.equal(updates.state.status, 'downloaded');
});

test('runtime update checks read stable registry tags and cache metadata per registry', async () => {
  let calls = 0;
  const settings = { value: { registry: 'https://registry.npmjs.org' } };
  const runtime = new Runtime({ root: 'unused', settings, network: { json: async () => {
    calls++;
    return { name: '@agegr/pi-web', 'dist-tags': { latest: '0.18.0' }, versions: { '0.17.0': { engines: { node: '>=22' } }, '0.18.0': { engines: { node: '>=22' } }, '0.19.0-beta.1': { engines: { node: '>=22' } }, '0.20.0': { engines: { node: '>=99' } } } };
  } } });
  runtime.active = { version: '0.17.0' };
  assert.equal(runtime.snapshot().updateAvailable, false, 'No badge before a successful runtime check');
  assert.equal((await runtime.checkUpdate()).available, true);
  assert.equal(runtime.snapshot().updateAvailable, true, 'Sidebar uses the same runtime update result');
  assert.equal(runtime.snapshot().latest, '0.18.0');
  assert.deepEqual((await runtime.versions()).versions, ['0.18.0', '0.17.0']);
  assert.equal(calls, 1);
  settings.value.registry = 'https://registry.npmmirror.com';
  await runtime.checkUpdate();
  assert.equal(calls, 2);
});

test('runtime update badge clears after upgrade, ignores older releases and hides before deployment', () => {
  const runtime = new Runtime({ root: 'unused' });
  runtime.latest = '0.18.0';
  assert.equal(runtime.snapshot().updateAvailable, false);
  runtime.active = { version: '0.17.0' };
  assert.equal(runtime.snapshot().updateAvailable, true);
  runtime.active = { version: '0.18.0' };
  assert.equal(runtime.snapshot().updateAvailable, false);
  runtime.active = { version: '0.19.0' };
  assert.equal(runtime.snapshot().updateAvailable, false);
  runtime.active = { version: '0.9.0' };
  assert.equal(runtime.snapshot().updateAvailable, true, 'Use semantic, not lexical version ordering');
});

test('an incompatible latest tag falls back to an installable version for both entry points', async () => {
  const runtime = new Runtime({ root: 'unused' });
  runtime.active = { version: '0.17.0' };
  runtime.registryMetadata = async () => ({ 'dist-tags': { latest: '0.19.0' }, versions: {
    '0.17.0': {}, '0.18.0': {}, '0.19.0': { engines: { node: '>=99' } }, '0.20.0': {},
  } });
  const recommended = (await runtime.versions()).recommended_version;
  assert.equal(recommended, '0.18.0');
  assert.equal((await runtime.checkUpdate()).latest, recommended);
  runtime.active = { version: recommended };
  assert.equal((await runtime.checkUpdate()).available, false);
  assert.equal(runtime.snapshot().updateAvailable, false);
});
