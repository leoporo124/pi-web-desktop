'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { APP_ID, TEST_APP_ID, prepareNotificationIdentity, enableNativeNotifications } = require('../src/lib/notification-identity.cjs');

test('shortcut or toast registration failure disables only native notifications', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pi-notification-failure-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const lines = [];
  const options = { app: { isPackaged: true, getPath: () => root }, shell: { writeShortcutLink: () => false }, executable: path.join(root, 'Pi Web Test.exe'), testBuild: true, logger: { log: line => lines.push(line) } };
  let activated = false;
  assert.equal(await enableNativeNotifications(options, () => { activated = true; return true; }), false);
  assert.equal(activated, false);
  options.shell.writeShortcutLink = () => true;
  assert.equal(await enableNativeNotifications(options, () => { throw new Error('registration failed'); }), false);
  assert.equal(lines.length, 2);
  assert.match(lines[0], /无法准备 Windows 通知启动入口/);
  assert.match(lines[1], /registration failed/);
  assert.equal(await enableNativeNotifications(options, () => true), true);
});

test('packaged notification shortcut always names the running EXE, with stable isolated test identity', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pi-notification-identity-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const writes = [];
  const app = { isPackaged: true, getPath: () => root };
  const shell = { writeShortcutLink: (...args) => { writes.push(args); return true; } };
  const logger = { log() {} };
  for (const testBuild of [false, true, false]) await prepareNotificationIdentity({ app, shell, executable: 'C:\\Program Files\\Pi Web\\Pi Web.exe', testBuild, logger });
  assert.equal(writes[0][2].appUserModelId, APP_ID);
  assert.equal(writes[1][2].appUserModelId, TEST_APP_ID);
  assert.equal(writes[0][2].toastActivatorClsid, writes[2][2].toastActivatorClsid);
  assert.notEqual(writes[0][2].toastActivatorClsid, writes[1][2].toastActivatorClsid);
  assert.equal(path.basename(writes[1][0]), 'Pi Web Test.lnk');
  assert.equal(writes[0][2].target, 'C:\\Program Files\\Pi Web\\Pi Web.exe');
  assert.equal(writes[0][2].args, '');
  app.isPackaged = false;
  await prepareNotificationIdentity({ app, shell, executable: 'electron.exe', logger });
  assert.equal(writes.length, 3, 'Bare development Electron must never register a toast entry');
});

test('only this project\'s legacy production-identity Electron shortcut is removed', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pi-notification-legacy-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const programs = path.join(root, 'Microsoft', 'Windows', 'Start Menu', 'Programs');
  const legacy = path.join(programs, 'Electron.lnk');
  await fs.mkdir(programs, { recursive: true });
  await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'pi-web-desktop' }));
  const link = { target: path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe'), args: '', appUserModelId: APP_ID };
  const shell = { readShortcutLink: () => link, writeShortcutLink: () => true };
  const options = { app: { isPackaged: true, getPath: () => root }, shell, executable: 'Pi Web.exe', logger: { log() {} } };
  await fs.writeFile(legacy, 'legacy');
  await prepareNotificationIdentity(options);
  await assert.rejects(fs.access(legacy), { code: 'ENOENT' });
  for (const changes of [{ appUserModelId: 'another.app' }, { args: 'another-app' }, { target: 'C:\\Other\\electron.exe' }]) {
    await fs.writeFile(legacy, 'unrelated');
    const original = { ...link };
    Object.assign(link, changes);
    await prepareNotificationIdentity(options);
    assert.equal(await fs.readFile(legacy, 'utf8'), 'unrelated');
    Object.assign(link, original);
  }
});
