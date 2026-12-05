'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file));

test('installer offers both scopes and permits elevation without requiring the application to run as admin', () => {
  const { build } = JSON.parse(read('package.json'));
  assert.equal(build.nsis.oneClick, false);
  assert.equal(build.nsis.perMachine, false);
  assert.equal(build.nsis.allowElevation, true);
  assert.equal(build.nsis.packElevateHelper, true);
  assert.ok(!build.win.requestedExecutionLevel || build.win.requestedExecutionLevel === 'asInvoker');
});

test('settings retain their original controls without cache management IPC', () => {
  const settings = read('frontend/src/views/Settings.vue').toString();
  const titles = [...settings.matchAll(/<n-card title="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(titles, ['网络与依赖源', '桌面与数据', '软件更新', '重置修复']);
  for (const file of ['frontend/src/views/Settings.vue', 'src/main.cjs', 'src/preload.cjs']) {
    const source = read(file).toString();
    assert.ok(!source.includes('legacy-cache-info'), file);
    assert.ok(!source.includes('clear-legacy-cache'), file);
  }
});

test('taskbar identity is set before the window becomes visible and matches installer appId', () => {
  const source = read('src/main.cjs').toString();
  const { build } = JSON.parse(read('package.json'));
  const identity = require('../src/lib/notification-identity.cjs');
  assert.equal(identity.APP_ID, build.appId);
  assert.notEqual(identity.TEST_APP_ID, build.appId);
  assert.ok(source.includes('testBuild ? TEST_APP_ID : PRODUCTION_APP_ID'));
  assert.ok(source.includes('app.setAppUserModelId(APP_ID)'));
  assert.ok(source.includes('window.setAppDetails({ appId: APP_ID, appIconPath: app.isPackaged ? process.execPath'));
  assert.ok(source.indexOf('window.setAppDetails(') < source.indexOf('window.show();\n  try'));
});

test('official Pi branding is synchronized and Windows icons include small and large sizes', () => {
  assert.deepEqual(read('assets/icon.png'), read('frontend/public/icon.png'));
  const source = read('assets/pi-agent-logo.svg').toString();
  for (const color of ['#F09082', '#4D9ABF', '#F1BE58']) assert.ok(source.includes(color));
  const ico = read('build/icon.ico');
  assert.equal(ico.readUInt16LE(2), 1);
  const sizes = [];
  for (let i = 0; i < ico.readUInt16LE(4); i++) {
    const entry = 6 + i * 16;
    sizes.push(ico[entry] || 256);
    const start = ico.readUInt32LE(entry + 12);
    const bytes = ico.readUInt32LE(entry + 8);
    assert.ok(start + bytes <= ico.length);
    assert.equal(ico.subarray(start + 1, start + 4).toString(), 'PNG');
  }
  assert.deepEqual(sizes, [16, 24, 32, 48, 64, 128, 256]);
});
