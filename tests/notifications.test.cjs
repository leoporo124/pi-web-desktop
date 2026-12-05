'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const vm = require('node:vm');
const { DesktopNotifications, isRuntimeUrl, notificationPayload } = require('../src/lib/notifications.cjs');

function fixture() {
  const created = [];
  class Notification extends EventEmitter {
    static isSupported() { return true; }
    constructor(options) { super(); this.options = options; created.push(this); }
    show() { this.shown = true; }
    close() { this.emit('close'); }
  }
  const messages = [];
  const frame = { url: 'http://127.0.0.1:12345/' };
  const contents = { mainFrame: frame, isDestroyed: () => false, send: (...args) => messages.push(args) };
  const context = { contents, port: 12345, running: true };
  const activated = [];
  const service = new DesktopNotifications({ Notification, icon: 'icon.png', getContext: () => context, activate: target => activated.push(target), logger: { log() {} } });
  return { service, context, created, activated, messages, event: { sender: contents, senderFrame: frame } };
}

test('notification origin and click links are limited to the current loopback runtime', () => {
  assert.equal(isRuntimeUrl('http://127.0.0.1:12345/?session=abc', 12345), true);
  for (const url of ['http://127.0.0.1:12346/', 'http://localhost:12345/', 'http://127.0.0.1:12345.evil/', 'https://evil.test/', 'http://name:pass@127.0.0.1:12345/']) assert.equal(isRuntimeUrl(url, 12345), false);
  const payload = { id: 'one', title: '完成', body: '任务完成', url: '/?session=abc' };
  assert.equal(notificationPayload(payload, 'http://127.0.0.1:12345').target, 'http://127.0.0.1:12345/?session=abc');
  for (const url of ['https://evil.test/', '//evil.test/', '/api/files', '/?redirect=evil', '/#other']) assert.equal(notificationPayload({ ...payload, url }, 'http://127.0.0.1:12345'), null);
  assert.equal(notificationPayload({ ...payload, body: 'x'.repeat(2001) }, 'http://127.0.0.1:12345'), null);
});

test('native notification bridge rejects management pages, subframes, stale ports and stopped runtime', () => {
  const { service, event, context, created } = fixture();
  const payload = { id: 'one', title: '完成' };
  assert.equal(service.show({ ...event, sender: {} }, payload), false);
  assert.equal(service.show({ ...event, senderFrame: { url: event.senderFrame.url } }, payload), false);
  context.port++;
  assert.equal(service.show(event, payload), false);
  context.port--;
  context.running = false;
  assert.equal(service.show(event, payload), false);
  assert.equal(created.length, 0);
});

test('native notifications preserve click routing, replace tags, and clean up on stop', async () => {
  const { service, event, created, activated, messages, context } = fixture();
  assert.equal(service.show(event, { id: 'one', title: '完成', tag: 'session:a', url: '/?session=a' }), true);
  assert.equal(created[0].shown, true);
  created[0].emit('click');
  created[0].emit('close');
  await Promise.resolve();
  assert.deepEqual(activated, ['http://127.0.0.1:12345/?session=a']);
  assert.deepEqual(messages[0], ['workspace:notification-event', { id: 'one', type: 'click' }]);
  service.show(event, { id: 'two', title: '完成', tag: 'session:a' });
  assert.equal(service.items.size, 1);
  assert.equal(service.items.has('one'), false);
  context.port++;
  created[1].emit('click');
  assert.equal(activated.length, 1);
  service.clear();
  assert.equal(service.items.size, 0);
});

test('native notification bridge bounds object count and notification bursts', () => {
  const { service, event, created } = fixture();
  for (let i = 0; i < 30; i++) service.show(event, { id: `n-${i}`, title: '完成' });
  assert.equal(created.length, 10);
  service.clear();
  assert.equal(service.recent.length, 0);
});

test('foreground workspace suppresses native notifications without changing upstream triggers', () => {
  const { service, event, context, created } = fixture();
  context.focused = true;
  assert.equal(service.show(event, { id: 'one', title: '前台不弹' }), 'suppressed');
  assert.equal(created.length, 0);
  assert.equal(service.recent.length, 0);
  context.focused = false;
  assert.equal(service.show(event, { id: 'two', title: '后台提醒' }), true);
  assert.equal(created.length, 1);
});

test('disabled notifications suppress both delivery and historical activation without fallback', async () => {
  const { service, event, context, created, activated } = fixture();
  context.enabled = false;
  assert.equal(service.show(event, { id: 'one', title: '关闭后不弹' }), 'suppressed');
  service.handleActivation({ type: 'click', arguments: '' });
  await new Promise(setImmediate);
  assert.equal(created.length, 0);
  assert.equal(activated.length, 0);
  assert.equal(service.recent.length, 0);
  context.enabled = true;
  assert.equal(service.show(event, { id: 'two', title: '重新开启' }), true);
  service.clear();
  assert.equal(service.items.size, 0);
});

test('COM callback falls back for history and cold launch but does not double-handle live clicks', async () => {
  const { service, event, created, activated } = fixture();
  service.handleActivation({ type: 'click', arguments: '' });
  await new Promise(setImmediate);
  assert.deepEqual(activated, [null]);
  service.show(event, { id: 'one', title: '完成', url: '/?session=a' });
  service.handleActivation({ type: 'click', arguments: '' });
  created[0].emit('click');
  await new Promise(setImmediate);
  assert.deepEqual(activated, [null, 'http://127.0.0.1:12345/?session=a']);
  service.handleActivation({ type: 'reply', arguments: '' });
  await Promise.resolve();
  assert.equal(activated.length, 2);
});

test('workspace shim supports upstream window and service-worker notifications without management IPC', async () => {
  let listener;
  const sent = [];
  const closed = [];
  let delivery = true;
  const page = { EventTarget, Event, Map, Promise, document: { hasFocus: () => true }, ServiceWorkerRegistration: function() {} };
  page.window = page;
  const electron = { ipcRenderer: {
    invoke: async (channel, value) => { if (channel === 'workspace:attention') return true; assert.equal(channel, 'workspace:notify'); sent.push(value); return delivery; },
    send: (channel, id) => { assert.equal(channel, 'workspace:notification-close'); closed.push(id); },
    on: (channel, callback) => { assert.equal(channel, 'workspace:notification-event'); listener = value => callback({}, value); },
  }, contextBridge: {
    exposeInMainWorld: (key, value) => { page[key] = value; },
    executeInMainWorld: ({ func }) => vm.runInNewContext(`(${func.toString()})()`, page),
  } };
  vm.runInNewContext(fs.readFileSync(require.resolve('../src/workspace-preload.cjs'), 'utf8'), { require: name => { assert.equal(name, 'electron'); return electron; }, process: { isMainFrame: true } });
  assert.equal(page.piDesktop, undefined);
  assert.equal(await page.Notification.requestPermission(), 'granted');
  listener({ type: 'attention', focused: false });
  assert.equal(page.document.hasFocus(), false);
  listener({ type: 'attention', focused: true });
  assert.equal(page.document.hasFocus(), true);
  const notification = new page.Notification('完成', { body: '完成内容', tag: 'a' });
  let clicked = 0;
  notification.onclick = () => { clicked++; notification.close(); };
  await Promise.resolve();
  listener({ id: notification.id, type: 'click' });
  assert.equal(clicked, 1);
  assert.deepEqual(closed, [notification.id]);
  await new page.ServiceWorkerRegistration().showNotification('等待输入', { data: { url: '/?session=abc' } });
  assert.equal(sent[1].url, '/?session=abc');
  delivery = 'suppressed';
  const foreground = new page.Notification('前台不弹');
  let shown = false;
  foreground.onshow = () => { shown = true; };
  assert.equal(await foreground.delivery, true);
  assert.equal(shown, false);
  assert.equal(foreground.closed, true);
  // A suppressed SW notification succeeds, so upstream does not fall back.
  await new page.ServiceWorkerRegistration().showNotification('前台不弹');
});
