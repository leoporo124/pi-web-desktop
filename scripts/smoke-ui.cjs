'use strict';

const { _electron } = require('playwright');
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const root = path.join(__dirname, '..');
const artifacts = process.env.PI_UI_ARTIFACTS || path.join(require('node:os').tmpdir(), 'pi-web-vue-smoke');

const waitState = require('./wait-state.cjs');

async function main() {
  await fs.mkdir(artifacts, { recursive: true });
  const env = { ...process.env, PI_WEB_DESKTOP_TEST_DATA: process.env.PI_UI_DATA || path.join(artifacts, 'profile') };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.PI_WEB_DESKTOP_UI_SMOKE;
  const executablePath = process.env.PI_UI_EXE;
  const application = await _electron.launch({
    ...(executablePath ? { executablePath, args: [] } : { args: [root] }),
    env, timeout: 40_000
  });
  const errors = [];
  application.process().stderr.on('data', data => console.log(data.toString().trim()));
  try {
    const page = await application.firstWindow();
    await page.emulateMedia({ reducedMotion: 'reduce' });
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') console.log('Renderer:', message.text()); });
    await page.getByRole('heading', { name: '概览', exact: true }).waitFor({ timeout: 30_000 });
    await page.waitForFunction(() => document.body.textContent.includes('部署服务') || document.body.textContent.includes('停止服务') || document.body.textContent.includes('启动服务'));
    await page.getByText('运行控制', { exact: true }).waitFor();
    let state = await page.evaluate(() => window.piDesktop.invoke('state'));
    assert.equal(state.runtime.error, '');
    if (!state.runtime.installed && process.env.PI_UI_DEPLOY === '1') {
      await page.getByText('部署服务', { exact: true }).click();
      const deploy = page.getByRole('button', { name: '开始部署', exact: true });
      await deploy.waitFor();
      await page.waitForFunction(() => Array.from(document.querySelectorAll('button')).some(button => button.textContent.trim() === '开始部署' && !button.disabled), null, { timeout: 120_000 });
      await deploy.click();
      await waitState(page, 'started', 20 * 60_000);
      state = await page.evaluate(() => window.piDesktop.invoke('state'));
      assert.equal(state.runtime.error, '');
    }
    if (state.runtime.installed) {
      await waitState(page, 'started');
      await page.getByRole('menuitem').filter({ hasText: '概览' }).click();
    }
    await waitState(page, 'manage');
    await page.getByText('后台内存', { exact: true }).waitFor();
    if (state.runtime.installed) {
      await page.waitForFunction(async () => (await window.piDesktop.invoke('state')).runtime.memoryBytes > 0);
      await page.waitForFunction(() => /\d+\.\d MB/.test(document.body.textContent));
    }
    await page.screenshot({ path: path.join(artifacts, 'overview.png') });
    await page.getByRole('menuitem').filter({ hasText: '应用设置' }).click();
    await page.getByRole('heading', { name: '应用设置', exact: true }).waitFor();
    await page.getByPlaceholder('留空跟随系统，或填写 http://127.0.0.1:7890').waitFor();
    assert.ok(!(await page.locator('body').innerText()).includes('飞牛'));
    // Verify settings survive IPC, not just rendering.
    const original = await page.evaluate(() => window.piDesktop.invoke('get-settings'));
    await page.getByRole('switch').first().waitFor({ state: 'visible' });
    await page.waitForFunction(() => !document.querySelector('[role="switch"]')?.hasAttribute('disabled'));
    await page.getByRole('switch').first().click();
    await page.getByRole('button', { name: '保存设置', exact: true }).click();
    await page.waitForFunction(() => document.body.textContent.includes('设置已保存'));
    state = await page.evaluate(() => window.piDesktop.invoke('state'));
    assert.equal(state.settings.closeToTray, !original.closeToTray);
    await page.evaluate(value => window.piDesktop.invoke('save-settings', value), original);
    const beforeNotificationToggle = state.runtime.pid;
    await page.getByRole('switch', { name: '启用系统通知', exact: true }).click();
    await page.getByRole('button', { name: '保存设置', exact: true }).click();
    await page.evaluate(() => new Promise((resolve, reject) => {
      let off = () => {};
      const timeout = setTimeout(() => { off(); reject(new Error('Notification setting did not persist')); }, 10_000);
      const check = state => { if (!state.settings.notificationsEnabled && !state.runtime.busy) { clearTimeout(timeout); off(); resolve(true); } };
      off = window.piDesktop.subscribe(check);
      window.piDesktop.invoke('state').then(check, reject);
    }));
    state = await page.evaluate(() => window.piDesktop.invoke('state'));
    assert.equal(state.settings.notificationsEnabled, false);
    assert.equal(state.runtime.pid, beforeNotificationToggle);
    await page.screenshot({ path: path.join(artifacts, 'notification-switch.png') });
    await page.evaluate(value => window.piDesktop.invoke('save-settings', value), original);
    await page.screenshot({ path: path.join(artifacts, 'settings.png') });
    await page.getByRole('menuitem').filter({ hasText: '快照管理' }).click();
    await page.getByRole('heading', { name: '快照管理', exact: true }).waitFor();
    await page.getByRole('menuitem').filter({ hasText: '运行日志' }).click();
    await page.getByRole('heading', { name: '运行日志', exact: true }).waitFor();
    if (state.runtime.installed) {
      await page.getByRole('menuitem').filter({ hasText: '应用设置' }).click();
      await page.getByRole('heading', { name: '应用设置', exact: true }).waitFor();
      await page.getByRole('menuitem').filter({ hasText: '工作台' }).click();
      await waitState(page, 'chat');
      await page.waitForFunction(() => document.title === '工作台 · Pi Web' && document.querySelectorAll('.n-menu-item-content--selected').length === 1);
      assert.equal(await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle()), '工作台 · Pi Web', 'Native Windows title must match workspace');
      assert.ok(await page.locator('.n-menu-item-content--selected').innerText().then(text => text.includes('工作台')));
      const chat = await application.waitForEvent('window', { predicate: candidate => candidate !== page, timeout: 5000 }).catch(() => application.windows().find(candidate => candidate !== page));
      assert.ok(chat, 'Pi Web view must exist');
      await chat.waitForURL(/127\.0\.0\.1/);
      await chat.waitForLoadState('domcontentloaded');
      await chat.locator('button').first().waitFor();
      assert.ok((await chat.locator('body').innerText()).trim().length > 20, 'Chat must actually render');
      assert.ok(!(await chat.locator('body').innerText()).includes('Enter password'));
      assert.equal(await chat.evaluate(() => typeof window.piDesktop), 'undefined');
      assert.equal(await chat.evaluate(() => Notification.permission), 'granted');
      await chat.screenshot({ path: path.join(artifacts, 'pi-web-content.png') });
      // Parent capturePage omits native child views and looks falsely blank.
      const handle = await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getNativeWindowHandle().readBigUInt64LE().toString());
      execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'capture-window.ps1'), '-Handle', handle, '-Output', path.join(artifacts, 'chat.png')], { windowsHide: true });
      await page.getByRole('menuitem').filter({ hasText: '概览' }).click();
      await waitState(page, 'manage');
      await page.waitForFunction(() => document.title === '概览 · Pi Web' && document.querySelectorAll('.n-menu-item-content--selected').length === 1);
      assert.equal(await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle()), '概览 · Pi Web');
    }
    assert.deepEqual(errors, []);
    await fs.writeFile(path.join(artifacts, 'result.json'), JSON.stringify({ ok: true, packaged: Boolean(executablePath), installedRuntime: state.runtime.installed, errors }, null, 2));
    console.log(`UI SMOKE PASSED: original Vue views, IPC, settings persistence and navigation${state.runtime.installed ? ', including isolated Pi Web chat.' : ' (fresh profile, chat not deployed).'}`);
  } catch (error) {
    const page = application.windows()[0];
    if (page) {
      console.log('DOM:', await page.locator('body').innerText().catch(() => 'unavailable'));
      await page.screenshot({ path: path.join(artifacts, 'failure.png') }).catch(() => {});
    }
    throw error;
  } finally {
    await application.evaluate(({ app }) => app.quit()).catch(() => {});
    await application.close().catch(() => {});
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
