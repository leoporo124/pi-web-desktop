'use strict';

const { _electron } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const waitState = require('./wait-state.cjs');
const root = path.join(__dirname, '..');
const artifacts = process.env.PI_NAV_ARTIFACTS || path.join(require('node:os').tmpdir(), 'pi-web-navigation');

async function main() {
  await fs.mkdir(artifacts, { recursive: true });
  const env = { ...process.env, PI_WEB_DESKTOP_TEST_DATA: process.env.PI_UI_DATA || path.join(root, '.smoke-data') };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.PI_WEB_DESKTOP_UI_SMOKE;
  const executablePath = process.env.PI_UI_EXE;
  const application = await _electron.launch({ ...(executablePath ? { executablePath, args: [] } : { args: [root] }), env, timeout: 40_000 });
  try {
    const page = await application.firstWindow();
    await waitState(page, 'started');
    const chat = application.windows().find(candidate => candidate !== page) || await application.waitForEvent('window', { predicate: candidate => candidate !== page });
    await chat.locator('button').first().waitFor();
    // Test real motion, not only prefers-reduced-motion as the general UI test.
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await chat.emulateMedia({ reducedMotion: 'no-preference' });
    const installRecorder = `(() => {
      globalThis.piMotionRecords = [];
      const animate = Element.prototype.animate;
      Element.prototype.animate = function(frames, options) {
        if (options?.id === 'pi-desktop-page-transition') piMotionRecords.push({ frames, options });
        return animate.call(this, frames, options);
      };
    })()`;
    await application.evaluate(async ({ webContents }, code) => {
      for (const contents of webContents.getAllWebContents().filter(item => /^(pi-app:|http:\/\/127\.0\.0\.1:)/.test(item.getURL()))) {
        await contents.executeJavaScriptInIsolatedWorld(1004, [{ code }]);
      }
    }, installRecorder);
    await page.evaluate(() => window.piDesktop.invoke('page', 'manage'));
    await page.getByRole('menuitem').filter({ hasText: '应用设置' }).click();
    await page.getByRole('heading', { name: '应用设置', exact: true }).waitFor();
    await page.waitForFunction(() => document.title === '应用设置 · Pi Web');
    assert.equal(await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle()), '应用设置 · Pi Web');
    const navigationStart = await chat.evaluate(() => performance.timeOrigin);
    await page.evaluate(() => window.piDesktop.invoke('page', 'chat'));
    assert.equal(await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle()), '工作台 · Pi Web');
    // A hidden renderer title change must never overwrite the foreground title.
    await page.evaluate(() => { document.title = '概览 · Pi Web'; });
    await page.waitForFunction(() => document.title === '概览 · Pi Web');
    assert.equal(await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle()), '工作台 · Pi Web');
    for (let i = 0; i < 3; i++) {
      await page.evaluate(() => window.piDesktop.invoke('page', 'manage'));
      await page.evaluate(() => window.piDesktop.invoke('page', 'chat'));
    }
    // Exercise actual sidebar input with animations enabled, not only IPC.
    for (const label of ['概览', '快照管理', '运行日志', '应用设置']) {
      await page.getByRole('menuitem').filter({ hasText: label }).click();
      await waitState(page, 'manage');
      await page.getByRole('heading', { name: label, exact: true }).waitFor();
      await page.waitForFunction(() => !document.querySelector('[data-manage-motion]').getAnimations().some(animation => animation.playState === 'running'));
      assert.equal(await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle()), `${label} · Pi Web`);
      await page.getByRole('menuitem').filter({ hasText: '工作台' }).click();
      await waitState(page, 'chat');
      await chat.waitForFunction(() => !document.getAnimations().some(animation => animation.id === 'pi-desktop-page-transition' && animation.playState === 'running'));
      assert.equal(await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle()), '工作台 · Pi Web');
    }
    assert.equal(await chat.evaluate(() => performance.timeOrigin), navigationStart, 'Workspace switching must not reload the page/session');
    const records = await application.evaluate(async ({ webContents }) => {
      const result = {};
      for (const contents of webContents.getAllWebContents().filter(item => /^(pi-app:|http:\/\/127\.0\.0\.1:)/.test(item.getURL()))) {
        result[contents.getURL().startsWith('pi-app:') ? 'manage' : 'chat'] = await contents.executeJavaScriptInIsolatedWorld(1004, [{ code: 'globalThis.piMotionRecords' }]);
      }
      return result;
    });
    for (const key of ['manage', 'chat']) {
      assert.ok(records[key].some(record => record.frames[0].opacity === 0), `${key} enter motion missing`);
      assert.ok(records[key].every(record => record.frames[1].opacity === 1), `${key} must not fade out`);
      for (const { options } of records[key]) { assert.equal(options.duration, 150); assert.equal(options.easing, 'cubic-bezier(0.16, 1, 0.3, 1)'); }
    }
    // Fast direction changes must not leave a stale native view/title/opacity.
    await page.evaluate(() => Promise.all([window.piDesktop.invoke('page', 'manage'), window.piDesktop.invoke('page', 'chat'), window.piDesktop.invoke('page', 'manage')]));
    assert.equal((await page.evaluate(() => window.piDesktop.invoke('state'))).page, 'manage');
    await page.evaluate(() => window.piDesktop.invoke('page', 'chat'));
    assert.equal(await chat.evaluate(() => getComputedStyle(document.documentElement).opacity), '1');
    assert.equal(await page.locator('.n-menu-item-content--selected').count(), 1);
    assert.equal(await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle()), '工作台 · Pi Web');
    await chat.screenshot({ path: path.join(artifacts, 'workspace-content.png') });
    const handle = await application.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      window.show(); window.focus();
      return window.getNativeWindowHandle().readBigUInt64LE().toString();
    });
    execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'capture-window.ps1'), '-Handle', handle, '-Output', path.join(artifacts, 'workspace.png')], { windowsHide: true });
    await fs.writeFile(path.join(artifacts, 'result.json'), JSON.stringify({ ok: true, packaged: Boolean(executablePath), nativeTitles: true, hiddenTitleCannotOverride: true, actualSidebarClicks: true, noWorkspaceReload: true, rapidSwitching: true, motion: records }, null, 2));
    console.log('NAVIGATION SMOKE PASSED: native titles, incoming 150ms fade, no reload, rapid switching.');
  } finally {
    await application.evaluate(({ app }) => app.quit()).catch(() => {});
    await application.close().catch(() => {});
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
