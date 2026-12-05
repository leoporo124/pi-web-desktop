'use strict';

// Uses only the separate smoke profile and a fresh headless Edge context. The
// optional real-browser check opens one URL through Windows, never closes an
// existing user browser or changes its settings. Test passwords are synthetic.
const { _electron, chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const waitState = require('./wait-state.cjs');
const root = path.join(__dirname, '..');
const artifacts = process.env.PI_ACCESS_ARTIFACTS || path.join(require('node:os').tmpdir(), 'pi-web-access');
const profile = process.env.PI_UI_DATA || path.join(root, '.smoke-data');
const passwordOne = 'Pi access smoke 密码 01';
const passwordTwo = 'Pi access smoke 密码 02';

async function main() {
  await fs.mkdir(artifacts, { recursive: true });
  const env = { ...process.env, PI_WEB_DESKTOP_TEST_DATA: profile, PI_WEB_PASSWORD: 'inherited-must-not-enable-auth' };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.PI_WEB_DESKTOP_UI_SMOKE;
  const executablePath = process.env.PI_UI_EXE;
  const launch = () => _electron.launch({ ...(executablePath ? { executablePath, args: [] } : { args: [root] }), env, timeout: 40_000 });
  let application;
  let browser;
  let original;
  let page;
  let chat;
  const opened = [];
  try {
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    const context = await browser.newContext({ serviceWorkers: 'block' });
    const web = await context.newPage();
    application = await launch();
    page = await application.firstWindow();
    await waitState(page, 'started');
    original = await page.evaluate(() => window.piDesktop.invoke('get-settings'));
    assert.equal(original.webPassword, '', 'Smoke profile must begin password-free');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    chat = application.windows().find(candidate => candidate !== page) || await application.waitForEvent('window', { predicate: candidate => candidate !== page });
    await chat.emulateMedia({ reducedMotion: 'reduce' });

    async function installShellCapture(real) {
      await application.evaluate(({ shell }, real) => {
        global.piAccessOpened = [];
        const open = shell.openExternal.bind(shell);
        shell.openExternal = async url => {
          global.piAccessOpened.push(url);
          if (real && global.piAccessOpened.length === 1) await open(url);
        };
      }, real);
    }
    async function openOverview() {
      await page.getByRole('menuitem').filter({ hasText: '概览' }).click();
      await waitState(page, 'manage');
      await page.getByRole('heading', { name: '概览', exact: true }).waitFor();
    }
    async function browserEntry() {
      const before = await application.evaluate(() => global.piAccessOpened.length);
      await page.getByRole('button', { name: '浏览器打开', exact: true }).click();
      const url = await application.evaluate(async (_electron, before) => {
        // Await the IPC handler completion via a same-renderer state roundtrip.
        if (global.piAccessOpened.length !== before + 1) throw new Error('Browser entry did not call shell.openExternal');
        return global.piAccessOpened.at(-1);
      }, before);
      const state = await page.evaluate(() => window.piDesktop.invoke('state'));
      assert.equal(state.page, 'manage', 'External entry must not switch to embedded workspace');
      assert.equal(url, `http://127.0.0.1:${state.runtime.port}/`);
      opened.push(url);
      return url;
    }
    async function verifyWorkspace() {
      const before = await application.evaluate(() => global.piAccessOpened.length);
      await page.getByRole('menuitem').filter({ hasText: '工作台' }).click();
      await waitState(page, 'chat');
      await chat.waitForURL(url => url.pathname !== '/login');
      await chat.locator('button').first().waitFor();
      assert.equal(await chat.evaluate(() => typeof window.piDesktop), 'undefined');
      assert.equal(await application.evaluate(() => global.piAccessOpened.length), before, 'Sidebar workspace must remain embedded');
      assert.equal(await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle()), '工作台 · Pi Web');
    }
    async function changePassword(value, cancel = false) {
      await page.getByRole('menuitem').filter({ hasText: '应用设置' }).click();
      await waitState(page, 'manage');
      const input = page.getByPlaceholder('留空直接访问，无需登录');
      await input.waitFor();
      await input.fill(value);
      await page.getByRole('button', { name: '保存设置', exact: true }).click();
      await page.getByText('保存并重启服务？', { exact: true }).waitFor();
      if (cancel) {
        await page.getByRole('dialog').getByRole('button', { name: '取消', exact: true }).click();
        await page.getByRole('dialog').waitFor({ state: 'hidden' });
        return;
      }
      await page.getByRole('button', { name: '保存并重启', exact: true }).click();
      // Sync DOM predicate: disabled save means config save and refetch completed.
      await page.waitForFunction(() => [...document.querySelectorAll('button')].some(button => button.textContent.trim() === '保存设置' && button.disabled && !button.classList.contains('n-button--loading')), null, { timeout: 120_000 });
      const config = await page.evaluate(() => window.piDesktop.invoke('get-settings'));
      assert.equal(config.webPassword, value);
      const state = await page.evaluate(() => window.piDesktop.invoke('state'));
      assert.equal(state.runtime.status, 'running');
      assert.equal(state.runtime.busy, false);
      assert.equal(state.settings.webPasswordSet, Boolean(value));
      assert.equal(Object.hasOwn(state.settings, 'webPassword'), false);
      assert.ok(!JSON.stringify(state).includes(passwordOne) && !JSON.stringify(state).includes(passwordTwo), 'Password leaked to state/logs');
    }
    async function browserAuth(url, password) {
      await context.clearCookies();
      const response = await web.goto(url);
      assert.equal(response.status(), 200);
      if (password) {
        assert.equal(new URL(web.url()).pathname, '/login');
        const input = web.locator('input[type="password"]');
        await input.waitFor();
        await input.fill(password);
        await web.locator('form button[type="submit"]').click();
        await web.waitForURL(url);
      } else assert.equal(new URL(web.url()).pathname, '/');
      const auth = await web.evaluate(() => fetch('/api/web-auth').then(response => response.json()));
      assert.equal(auth.enabled, Boolean(password));
      assert.equal(auth.authenticated, true);
      assert.equal((await context.request.get(url + 'api/agent/running')).status(), 200);
    }

    await installShellCapture(process.env.PI_ACCESS_REAL_BROWSER === '1');
    await openOverview();
    await browserAuth(await browserEntry(), '');
    await verifyWorkspace();
    const pid = (await page.evaluate(() => window.piDesktop.invoke('state'))).runtime.pid;
    await changePassword(passwordOne, true);
    assert.equal((await page.evaluate(() => window.piDesktop.invoke('state'))).runtime.pid, pid, 'Cancel must not restart service');
    assert.equal((await page.evaluate(() => window.piDesktop.invoke('get-settings'))).webPassword, '');
    await page.locator('#app').getByRole('button', { name: '取消', exact: true }).click();
    await changePassword(passwordOne);
    const stored = JSON.parse(await fs.readFile(path.join(profile, 'data', 'settings.json'), 'utf8'));
    assert.ok(stored.webPasswordEncrypted && !JSON.stringify(stored).includes(passwordOne));
    assert.equal(await application.evaluate(({ safeStorage }, value) => safeStorage.decryptString(Buffer.from(value, 'base64')), stored.webPasswordEncrypted), passwordOne);
    await page.screenshot({ path: path.join(artifacts, 'settings-password.png') });
    await openOverview();
    let url = await browserEntry();
    assert.equal((await context.request.get(url + 'api/agent/running')).status(), 401);
    await browserAuth(url, passwordOne);
    await web.screenshot({ path: path.join(artifacts, 'browser-authenticated.png') });
    await verifyWorkspace();

    // Real restart of desktop confirms DPAPI load and embedded auto-auth.
    await application.evaluate(({ app }) => app.quit());
    await application.close();
    application = await launch();
    page = await application.firstWindow();
    await waitState(page, 'started');
    chat = application.windows().find(candidate => candidate !== page) || await application.waitForEvent('window', { predicate: candidate => candidate !== page });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await chat.emulateMedia({ reducedMotion: 'reduce' });
    await installShellCapture(false);
    assert.equal((await page.evaluate(() => window.piDesktop.invoke('get-settings'))).webPassword, passwordOne);
    await verifyWorkspace();
    const oldCookie = (await context.cookies()).find(cookie => cookie.name === 'pi_web_session');
    assert.ok(oldCookie);
    await changePassword(passwordTwo);
    await openOverview();
    url = await browserEntry();
    assert.equal((await fetch(url + 'api/agent/running', { headers: { Cookie: `pi_web_session=${oldCookie.value}` } })).status, 401, 'Old browser cookie must fail after password change');
    assert.equal((await fetch(url + 'api/agent/running', { headers: { Authorization: 'Basic ' + Buffer.from('pi:' + passwordOne).toString('base64') } })).status, 401, 'Old password must fail');
    // Let the upstream tell us its retry interval, rather than guessing a sleep.
    const throttle = await fetch(url + 'api/web-auth', { headers: { Authorization: 'Basic ' + Buffer.from('pi:' + passwordOne).toString('base64') } });
    if (throttle.status === 429) await new Promise(resolve => setTimeout(resolve, Number(throttle.headers.get('retry-after') || '1') * 1000 + 100));
    await browserAuth(url, passwordTwo);
    await verifyWorkspace();
    await changePassword('');
    await openOverview();
    await browserAuth(await browserEntry(), '');
    await verifyWorkspace();
    const cookies = await application.evaluate(async ({ session }) => session.fromPartition('persist:pi-workspace').cookies.get({ name: 'pi_web_session' }));
    assert.equal(cookies.length, 0, 'Clearing password removes stale desktop auth cookie');
    await page.evaluate(value => window.piDesktop.invoke('save-settings', value), original);
    await fs.writeFile(path.join(artifacts, 'result.json'), JSON.stringify({ ok: true, packaged: Boolean(executablePath), legacyDefaultDirectAccess: true, uiCancelNoRestart: true, passwordSetLoginChangeClear: true, windowsDpapiAndDesktopRelaunch: true, oldPasswordAndCookieRejected: true, embeddedAutoAuth: true, entryPointsSeparate: true, passwordNotInStateLogsOrFile: true, realDefaultBrowserOpened: process.env.PI_ACCESS_REAL_BROWSER === '1', browser: 'isolated headless Microsoft Edge', opens: opened }, null, 2));
    console.log('ACCESS SMOKE PASSED: optional password, browser login/change/clear, DPAPI/relaunch, old password/cookie invalidation, embedded auto-auth, separate entry points.');
  } finally {
    if (application) {
      if (original && page) await page.evaluate(value => window.piDesktop.invoke('save-settings', value), original).catch(() => {});
      await application.evaluate(({ app }) => app.quit()).catch(() => {});
      await application.close().catch(() => {});
    }
    await browser?.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
