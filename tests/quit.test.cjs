'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const vm = require('node:vm');

function fixture() {
  const source = fs.readFileSync(require.resolve('../src/main.cjs'), 'utf8');
  const events = [];
  const contents = new EventEmitter();
  const f = { events, contents, destroyed: false, autoDestroy: true, quitPending: false, quitClosing: false, quitting: false, loadedPort: 1234, trayState: '', trayMenu: [], errors: [], prompts: [], response: 0, page: 'chat' };
  contents.isDestroyed = () => f.destroyed;
  f.destroy = () => { f.destroyed = true; events.push('disconnected'); contents.emit('destroyed'); };
  contents.close = options => {
    assert.equal(options.waitForBeforeUnload, false);
    events.push('close-client');
    if (f.autoDestroy) queueMicrotask(f.destroy);
  };
  f.view = { webContents: contents };
  f.window = { contentView: { removeChildView: () => events.push('detach-view') }, hide: () => events.push('hide'), isMinimized: () => false, show: () => events.push('show'), focus() {} };
  f.navigation = { invalidate: () => events.push('invalidate') };
  f.notifications = { clear: () => events.push('clear-notifications') };
  f.runtime = { status: 'running', active: {}, busy: false, requireIdle: async () => { events.push('check-tasks'); }, shutdown: async () => {
    assert.ok(f.destroyed, 'Client connections must close before backend shutdown');
    events.push('shutdown');
  } };
  f.network = { close: async () => events.push('close-network') };
  f.proxyController = { close: async () => events.push('close-proxy') };
  f.logger = { log: line => events.push('log:' + line) };
  f.tray = { isDestroyed: () => false, setToolTip: text => { f.tooltip = text; }, setContextMenu: menu => { f.trayMenu = menu; }, destroy: () => events.push('destroy-tray') };
  f.Menu = { buildFromTemplate: items => items };
  f.app = { quit: () => { assert.equal(f.quitting, true, 'before-quit must see the guard synchronously'); events.push('quit'); } };
  f.dialog = { showMessageBox: async (_window, options) => { f.prompts.push(options); return { response: f.response }; }, showErrorBox: (_title, text) => f.errors.push(text) };
  f.loadChat = async () => { events.push('restore-client'); };
  f.setPage = async () => {};
  f.setTimeout = setTimeout; f.clearTimeout = clearTimeout;
  vm.createContext(f);
  for (const name of ['showWindow', 'updateTray', 'closeWorkspaceForQuit', 'requestQuit']) {
    const match = source.match(new RegExp(String.raw`(?:async )?function ${name}\([^)]*\) \{[\s\S]*?\n\}`));
    // showWindow is intentionally kept on a single line in main.cjs.
    const code = name === 'showWindow' ? source.match(/^function showWindow.*$/m)?.[0] : match?.[0];
    assert.ok(code, name);
    vm.runInContext(code, f);
  }
  return f;
}

test('quit waits for actual client disconnection before backend shutdown and rejects duplicate clicks', async () => {
  const f = fixture();
  f.autoDestroy = false;
  const pending = f.requestQuit();
  assert.equal(f.tooltip, 'Pi Web · 正在检查任务…');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.tooltip, 'Pi Web · 正在退出…');
  assert.equal(f.trayMenu.length, 1);
  assert.equal(f.trayMenu[0].enabled, false);
  f.showWindow();
  assert.ok(!f.events.includes('show'));
  assert.ok(!f.events.includes('shutdown'));
  await f.requestQuit();
  f.destroy();
  await pending;
  assert.equal(f.events.filter(x => x === 'check-tasks').length, 1);
  assert.equal(f.events.filter(x => x === 'quit').length, 1);
  assert.ok(f.events.indexOf('disconnected') < f.events.indexOf('shutdown'));
  assert.ok(f.events.indexOf('shutdown') < f.events.indexOf('close-network'));
  assert.ok(f.events.indexOf('close-network') < f.events.indexOf('close-proxy'));
  assert.ok(f.events.indexOf('close-proxy') < f.events.indexOf('quit'));
  assert.equal(f.view, null);
  assert.equal(f.loadedPort, null);
  assert.equal(f.contents.listenerCount('destroyed'), 0);
});

test('cancelling task interruption leaves the workspace connected and restores the tray', async () => {
  const f = fixture();
  f.runtime.requireIdle = async () => { throw new Error('active task'); };
  await f.requestQuit();
  assert.equal(f.prompts.length, 1);
  assert.equal(f.prompts[0].defaultId, 0);
  assert.equal(f.prompts[0].cancelId, 0);
  assert.ok(!f.destroyed);
  assert.ok(!f.events.includes('shutdown'));
  assert.ok(!f.events.includes('quit'));
  assert.equal(f.quitClosing, false);
  assert.equal(f.quitPending, false);
  assert.equal(f.trayMenu.at(-1).label, '退出');
});

test('confirmed interruption disconnects the client before stopping the backend', async () => {
  const f = fixture();
  f.runtime.requireIdle = async () => { throw new Error('active task'); };
  f.response = 1;
  await f.requestQuit();
  assert.equal(f.prompts.length, 1);
  assert.ok(f.events.includes('shutdown'));
  assert.ok(f.events.includes('quit'));
});

test('maintenance refusal keeps the workspace connected', async () => {
  const f = fixture();
  f.runtime.busy = true;
  await f.requestQuit();
  assert.equal(f.prompts.length, 1);
  assert.ok(!f.destroyed);
  assert.ok(!f.events.includes('check-tasks'));
  assert.ok(!f.events.includes('quit'));
  assert.equal(f.quitPending, false);
});

test('shutdown failure restores access to the running workspace and permits retry', async () => {
  const f = fixture();
  f.runtime.shutdown = async () => { throw new Error('backend still running'); };
  await f.requestQuit();
  assert.deepEqual(f.errors, ['backend still running']);
  assert.ok(f.events.includes('restore-client'));
  assert.ok(f.events.includes('show'));
  assert.ok(!f.events.includes('destroy-tray'));
  assert.ok(!f.events.includes('quit'));
  assert.equal(f.quitClosing, false);
  assert.equal(f.quitPending, false);
  assert.equal(f.trayMenu.at(-1).label, '退出');
});

test('failed client close does not stop the backend and clears its event listener', async () => {
  const f = fixture();
  f.contents.close = () => { throw new Error('close failed'); };
  await f.requestQuit();
  assert.deepEqual(f.errors, ['close failed']);
  assert.equal(f.contents.listenerCount('destroyed'), 0);
  assert.ok(!f.events.includes('shutdown'));
  assert.ok(!f.events.includes('quit'));
});

test('client close timeout preserves the backend and allows the user to retry', async () => {
  const f = fixture();
  f.autoDestroy = false;
  f.setTimeout = fn => setTimeout(fn, 1);
  await f.requestQuit();
  assert.equal(f.errors.length, 1);
  assert.match(f.errors[0], /工作台连接尚未关闭/);
  assert.equal(f.contents.listenerCount('destroyed'), 0);
  assert.ok(!f.events.includes('shutdown'));
  assert.ok(!f.events.includes('quit'));
  assert.equal(f.quitPending, false);
});

test('quit also works before a workspace has been created', async () => {
  const f = fixture();
  f.view = null;
  f.runtime.shutdown = async () => f.events.push('shutdown');
  await f.requestQuit();
  assert.ok(!f.events.includes('close-client'));
  assert.ok(f.events.includes('shutdown'));
  assert.ok(f.events.includes('quit'));
  assert.deepEqual(f.errors, []);
});

test('update installation shares disconnection and shutdown ordering, with one confirmation and no second quit', async () => {
  const f = fixture();
  f.response = 1;
  f.autoDestroy = false;
  const install = () => {
    assert.equal(f.app.piUpdating, true);
    assert.equal(f.quitting, true);
    f.events.push('install');
  };
  const pending = f.requestQuit(install);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(await f.requestQuit(install), false);
  assert.equal(await f.requestQuit(), false);
  assert.ok(!f.events.includes('shutdown'));
  f.destroy();
  assert.equal(await pending, true);
  assert.equal(f.prompts.length, 1);
  assert.equal(f.prompts[0].defaultId, 0);
  assert.equal(f.prompts[0].cancelId, 0);
  assert.ok(f.events.indexOf('disconnected') < f.events.indexOf('shutdown'));
  assert.ok(f.events.indexOf('shutdown') < f.events.indexOf('close-network'));
  assert.ok(f.events.indexOf('close-proxy') < f.events.indexOf('install'));
  assert.equal(f.events.filter(event => event === 'install').length, 1);
  assert.ok(!f.events.includes('quit'));
});

test('cancelled update confirmation keeps the workspace and backend untouched', async () => {
  const f = fixture();
  assert.equal(await f.requestQuit(() => assert.fail('Installer must not run')), false);
  assert.ok(!f.destroyed);
  assert.ok(!f.events.includes('shutdown'));
  assert.equal(f.quitPending, false);
  assert.equal(f.quitClosing, false);
});

test('updates refuse maintenance or active tasks without offering forced interruption', async () => {
  for (const busy of [true, false]) {
    const f = fixture();
    f.runtime.busy = busy;
    f.runtime.requireIdle = async () => { throw new Error('active task'); };
    await assert.rejects(f.requestQuit(() => assert.fail('Installer must not run')), busy ? /维护/ : /active task/);
    assert.equal(f.prompts.length, 0);
    assert.ok(!f.destroyed);
    assert.ok(!f.events.includes('shutdown'));
    assert.equal(f.quitPending, false);
    assert.equal(f.quitClosing, false);
  }
});

test('updates recheck tasks and maintenance after confirmation before disconnecting', async () => {
  for (const busy of [true, false]) {
    const f = fixture();
    f.dialog.showMessageBox = async () => {
      f.runtime.busy = busy;
      f.runtime.requireIdle = async () => { throw new Error('new task'); };
      return { response: 1 };
    };
    await assert.rejects(f.requestQuit(() => assert.fail('Installer must not run')), busy ? /维护/ : /new task/);
    assert.ok(!f.destroyed);
    assert.ok(!f.events.includes('shutdown'));
    assert.equal(f.quitClosing, false);
    assert.equal(f.app.piUpdating, false);
  }
});

test('failed update disconnection preserves the backend and permits retry', async () => {
  const f = fixture();
  f.response = 1;
  f.contents.close = () => { throw new Error('close failed'); };
  await assert.rejects(f.requestQuit(() => assert.fail('Installer must not run')), /close failed/);
  assert.ok(!f.events.includes('shutdown'));
  assert.equal(f.contents.listenerCount('destroyed'), 0);
  assert.equal(f.quitPending, false);
  assert.equal(f.quitClosing, false);
  assert.equal(f.app.piUpdating, false);
});

test('an already-destroyed WebContentsView can be detached without accessing its dead contents', async () => {
  const f = fixture();
  // Electron clears WebContentsView.webContents when the contents are destroyed.
  f.destroy();
  f.view.webContents = undefined;
  await f.requestQuit();
  assert.ok(!f.events.includes('close-client'));
  assert.ok(f.events.includes('detach-view'));
  assert.ok(f.events.includes('quit'));
  assert.deepEqual(f.errors, []);
});
