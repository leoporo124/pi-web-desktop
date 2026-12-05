'use strict';

const { _electron } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const waitState = require('./wait-state.cjs');
const root = path.join(__dirname, '..');
const artifacts = process.env.PI_HEADER_ARTIFACTS || path.join(process.env.LOCALAPPDATA, 'Temp/opencode/pi-web-header-controls');

async function main() {
  await fs.mkdir(artifacts, { recursive: true });
  const env = { ...process.env, PI_WEB_DESKTOP_TEST_DATA: path.join(root, '.smoke-data') };
  delete env.ELECTRON_RUN_AS_NODE;
  const executablePath = process.env.PI_UI_EXE;
  const app = await _electron.launch({ ...(executablePath ? { executablePath, args: [] } : { args: [root] }), env, timeout: 40_000 });
  const errors = [];
  try {
    const page = await app.firstWindow();
    page.on('pageerror', error => errors.push(error.message));
    await waitState(page, 'started');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    const select = async label => {
      await page.getByRole('menuitem').filter({ hasText: label }).click();
      await waitState(page, 'manage');
      await page.getByRole('heading', { name: label, exact: true }).waitFor();
      assert.equal(await page.locator('[data-manage-header] h1').count(), 1);
    };
    await select('应用设置');
    const password = page.getByPlaceholder('留空直接访问，无需登录');
    const original = await password.inputValue();
    await password.fill('header controls synthetic');
    await page.getByRole('button', { name: '取消', exact: true }).waitFor();
    await select('概览');
    await select('应用设置');
    assert.equal(await password.inputValue(), 'header controls synthetic', 'Cached form state lost');
    await page.getByRole('button', { name: '取消', exact: true }).click();
    assert.equal(await password.inputValue(), original);
    await page.getByRole('button', { name: '取消', exact: true }).waitFor({ state: 'hidden' });
    await select('快照管理');
    await page.getByRole('button', { name: '创建快照', exact: true }).click();
    await page.getByRole('button', { name: '取消', exact: true }).click();
    await select('运行日志');
    const toggle = page.getByRole('button', { name: '自滚' });
    const before = await toggle.getByRole('switch').getAttribute('aria-checked');
    await toggle.click();
    assert.notEqual(await toggle.getByRole('switch').getAttribute('aria-checked'), before);
    await select('概览');
    await select('运行日志');
    assert.notEqual(await toggle.getByRole('switch').getAttribute('aria-checked'), before);
    await toggle.click();
    await page.locator('button[title="清空日志"]').click();
    await page.getByRole('button', { name: '取消', exact: true }).click();
    const geometry = await page.evaluate(() => {
      const log = document.querySelector('.n-log').getBoundingClientRect();
      const scroll = document.querySelector('[data-manage-content] .n-scrollbar-container');
      return { top: log.top, bottom: log.bottom, height: log.height, viewport: innerHeight, outerOverflow: scroll.scrollHeight - scroll.clientHeight };
    });
    console.log('Log geometry:', geometry);
    await page.screenshot({ path: path.join(artifacts, 'logs.png') });
    assert.ok(geometry.height > 250 && geometry.bottom <= geometry.viewport, 'Log panel must fit the content area');
    // Rapid actual menu input while cached pages are leaving/entering.
    await page.evaluate(async () => {
      const items = [...document.querySelectorAll('[role="menuitem"]')];
      for (const label of ['应用设置', '概览', '快照管理', '运行日志', '概览', '应用设置']) {
        items.find(item => item.textContent.includes(label)).querySelector('.n-menu-item-content').click();
        await new Promise(resolve => setTimeout(resolve, 35));
      }
    });
    await page.getByRole('heading', { name: '应用设置', exact: true }).waitFor();
    assert.equal(await page.locator('[data-manage-header] h1').count(), 1);
    assert.equal(await page.getByRole('button', { name: '保存设置', exact: true }).count(), 1);
    assert.deepEqual(errors, []);
    await fs.writeFile(path.join(artifacts, 'result.json'), JSON.stringify({ ok: true, cachedFormAndCancel: true, snapshotModal: true, logControlsAndGeometry: geometry, rapidSwitches: true, errors }, null, 2));
    console.log('HEADER CONTROLS PASSED: cached form/cancel, snapshot modal, log controls/layout and rapid switching.');
  } finally { await app.evaluate(({ app }) => app.quit()).catch(() => {}); await app.close().catch(() => {}); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
