'use strict';

// Browser-only regression coverage: no Electron, installed app, Windows input,
// installers, taskbar or process discovery/cleanup. Every IPC call is mocked.
const { chromium } = require('playwright');
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const { DEFAULT_UPDATE_FEED } = require('../src/lib/release-source.cjs');

const root = path.join(__dirname, '..', 'frontend', 'dist');
const version = require('../package.json').version;
const artifacts = path.join(process.env.LOCALAPPDATA, 'Temp', 'opencode', `pi-web-headless-${version}`);
const inspectOnly = process.argv.includes('--inspect');

async function verifyRuntimeBrand(page, colorScheme) {
  const brand = page.locator('[data-runtime-brand]');
  const badge = brand.getByText('Update', { exact: true });
  await brand.getByText('v0.17.0', { exact: true }).waitFor();
  assert.ok(!(await brand.textContent()).includes('Desktop'));
  for (const status of ['available', 'downloaded']) {
    await page.evaluate(status => window.__emit({ updates: { configured: true, status, version: '9.0.0', progress: 100, error: '' } }), status);
    assert.equal(await badge.count(), 0, 'Desktop updates must not appear in the Pi Web brand');
  }
  await page.evaluate(() => window.__runtime({ installed: false, version: '', latest: null, updateAvailable: false }));
  await brand.getByText('未部署', { exact: true }).waitFor();
  assert.equal(await badge.count(), 0);
  const deploy = page.getByRole('button', { name: '部署服务', exact: true });
  assert.equal(await page.getByText('在线部署', { exact: true }).count(), 0);
  await deploy.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog');
  await dialog.getByText('v0.18.0', { exact: true }).waitFor();
  await dialog.getByRole('button', { name: '开始部署' }).click();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => window.__calls.filter(call => call.action === 'install' && call.value === '0.18.0').length), 1);
  await page.evaluate(() => window.__runtime({ busy: true, progress: '正在下载运行环境 35%' }));
  await page.getByText('正在下载运行环境 35%', { exact: true }).waitFor();
  await page.evaluate(() => { window.__runtime({ busy: false, progress: '' }); window.__complete(); });
  await page.evaluate(() => window.__runtime({ installed: true, version: '0.17.0' }));
  await page.getByText('检查更新', { exact: true }).click();
  await page.getByRole('button', { name: '暂不更新', exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.__calls.at(-1).action), 'check-runtime-update');
  await badge.waitFor();
  await page.getByRole('button', { name: '暂不更新', exact: true }).click();
  await page.getByRole('button', { name: '暂不更新', exact: true }).waitFor({ state: 'hidden' });
  await page.evaluate(() => window.__emit({ updates: { configured: true, status: 'current', version: '', progress: 0, error: '' } }));
  assert.equal(await badge.count(), 1, 'Desktop update result must not clear a Pi Web update');
  await page.screenshot({ path: path.join(artifacts, `runtime-brand-${colorScheme}.png`) });
  await page.evaluate(() => window.__runtime({ version: '0.18.0', latest: '0.18.0', updateAvailable: false }));
  await brand.getByText('v0.18.0', { exact: true }).waitFor();
  await badge.waitFor({ state: 'hidden' });
  assert.match(await page.locator('[data-manage-motion]').textContent(), /底层: v0\.18\.0/);
  await page.evaluate(() => window.__runtime({ version: '0.17.0', latest: null, updateAvailable: false }));
}

async function main() {
  await fs.mkdir(artifacts, { recursive: true });
  const server = http.createServer(async (req, res) => {
    try {
      const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
      const file = path.resolve(root, `.${pathname === '/' ? '/index.html' : pathname}`);
      if (!file.startsWith(root + path.sep)) { res.writeHead(403).end(); return; }
      const data = await fs.readFile(file);
      res.setHeader('Content-Type', ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' })[path.extname(file)] || 'application/octet-stream');
      res.end(data);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  const errors = [];
  const results = [];
  try {
    browser = await chromium.launch({ headless: true });
    for (const colorScheme of ['light', 'dark']) {
      const context = await browser.newContext({ colorScheme, viewport: { width: 1100, height: 780 } });
      const page = await context.newPage();
      page.on('pageerror', error => errors.push(error.message));
      await page.addInitScript(({ appVersion, updateFeed }) => {
        const config = { registry: 'https://registry.npmjs.org', proxy: '', updateFeed, closeToTray: true, notificationsEnabled: true, webPassword: '' };
        let state = { revision: 1, appVersion, page: 'manage', runtime: { status: 'stopped', busy: false, error: '', progress: '', version: '0.17.0', latest: null, updateAvailable: false, installed: true, startedAt: 0, pid: null, memoryBytes: null }, settings: { ...config, webPasswordSet: false }, updates: { configured: true, status: 'idle', version: '', progress: 0, error: '' }, backups: [], logs: '2026-11-17 [INFO] info fixture\n2026-11-17 [WARN] warning fixture\n2026-11-17 [WARNING] warning alias\n2026-11-17 [ERROR] error fixture\n2026-11-17 [FATAL] fatal fixture\n2026-11-17 Pi Web listening on localhost\n2026-11-17 [None] untagged marker\n' };
        const listeners = new Set();
        window.__calls = [];
        let failInitialState = true;
        window.__pending = null;
        window.__complete = error => {
          const pending = window.__pending;
          window.__pending = null;
          if (error) pending.reject(new Error(error));
          else pending.resolve(structuredClone(state));
        };
        window.__emit = patch => {
          state = { ...state, logs: undefined, ...patch, revision: state.revision + 1 };
          for (const listener of listeners) listener(structuredClone(state));
        };
        window.__runtime = patch => window.__emit({ runtime: { ...state.runtime, ...patch } });
        window.piDesktop = {
          async invoke(action, value) {
            window.__calls.push({ action, value });
            if (action === 'state' && failInitialState) { failInitialState = false; throw new Error('initial state fixture'); }
            if (['backup', 'restore', 'start', 'install'].includes(action)) return new Promise((resolve, reject) => { window.__pending = { resolve, reject }; });
            if (action === 'runtime-versions') return { current_version: '', recommended_version: '0.18.0', versions: ['0.18.0', '0.17.0'] };
            if (action === 'check-runtime-update') {
              window.__runtime({ latest: '0.18.0', updateAvailable: true });
              return { current: state.runtime.version, latest: '0.18.0', available: true };
            }
            if (action === 'get-settings') return { ...config };
            if (action === 'page') state = { ...state, page: value };
            if (action === 'check-desktop-update') window.__emit({ updates: { ...state.updates, status: 'checking' } });
            if (action === 'download-desktop-update') window.__emit({ updates: { ...state.updates, status: 'downloading', progress: 0 } });
            return structuredClone(state);
          },
          subscribe(callback) { listeners.add(callback); return () => listeners.delete(callback); },
          onLog(callback) { window.__log = callback; return () => { delete window.__log; }; }
        };
      }, { appVersion: version, updateFeed: DEFAULT_UPDATE_FEED });
      await page.goto(`http://127.0.0.1:${server.address().port}`);
      const navigate = async label => {
        await page.getByRole('menuitem').filter({ hasText: label }).click();
        await page.getByRole('heading', { name: label, exact: true }).waitFor();
      };
      if (!inspectOnly) {
        await page.locator('.n-alert').filter({ hasText: '无法读取应用状态，请重试。' }).waitFor();
        assert.equal(await page.evaluate(() => window.__calls.filter(call => call.action === 'state').length), 1, 'Only one initial state request');
        assert.ok(!(await page.locator('body').innerText()).includes('正在自动重试'));
      }
      await page.getByRole('button', { name: '重试', exact: true }).click();
      await page.getByText('运行控制', { exact: true }).waitFor();
      if (!inspectOnly) {
        assert.equal(await page.evaluate(() => window.__calls.filter(call => call.action === 'state').length), 2);
        await verifyRuntimeBrand(page, colorScheme);
        // A state broadcast must not release an action that is still awaiting IPC.
        await page.getByText('启动服务', { exact: true }).click();
        await page.waitForFunction(() => Boolean(window.__pending));
        await page.evaluate(() => window.__emit({ runtime: { status: 'running', busy: false, error: '', progress: '', version: '0.17.0', latest: null, installed: true, startedAt: Date.now(), pid: 42, memoryBytes: 1024 ** 2 } }));
        await page.waitForFunction(() => document.querySelectorAll('.interactive-card.opacity-50').length === 4);
        await page.evaluate(() => window.__complete('start fixture'));
        await page.getByText('start fixture', { exact: true }).waitFor();
        await page.waitForFunction(() => ![...document.querySelectorAll('button')].find(button => button.textContent.trim() === '浏览器打开').disabled);
      }
      await navigate('运行日志');
      const select = page.locator('[data-manage-header] .n-select');
      await select.waitFor();
      const geometry = await select.evaluate(element => {
        const box = element.getBoundingClientRect();
        const selection = element.querySelector('.n-base-selection');
        const border = element.querySelector('.n-base-selection__border');
        const style = getComputedStyle(element.querySelector('.n-base-selection-label'));
        const borderStyle = border && getComputedStyle(border);
        return { x: box.x, y: box.y, width: box.width, height: box.height, text: element.textContent, background: style.backgroundColor, border: borderStyle?.border, borderColor: borderStyle?.borderColor, borderStyle: borderStyle?.borderStyle, className: selection.className, html: element.outerHTML };
      });
      await page.screenshot({ path: path.join(artifacts, `${inspectOnly ? 'before' : 'after'}-${colorScheme}.png`) });
      await select.click();
      const option = label => page.locator('.n-base-select-option').filter({ hasText: new RegExp(`^${label}$`) });
      await page.locator('.n-base-select-option').first().waitFor();
      await page.waitForFunction(() => {
        const option = document.querySelector('.n-base-select-option');
        if (!option) return false;
        for (let node = option; node; node = node.parentElement) {
          if (Number(getComputedStyle(node).opacity) < 0.99) return false;
        }
        return true;
      });
      const options = await page.locator('.n-base-select-option').allTextContents();
      await page.screenshot({ path: path.join(artifacts, `${inspectOnly ? 'before' : 'after'}-${colorScheme}-menu.png`) });
      results.push({ colorScheme, geometry, options });
      if (inspectOnly) await page.keyboard.press('Escape');
      else {
        assert.match(geometry.text, /全部/);
        assert.ok(geometry.height >= 30 && geometry.height <= 34, 'Filter height must match 32px toolbar buttons');
        assert.equal(geometry.borderStyle, 'solid', 'Selection border must be visible');
        assert.notEqual(geometry.borderColor, 'rgba(0, 0, 0, 0)', 'Selection border must not be transparent');
        assert.notEqual(geometry.background, 'rgba(0, 0, 0, 0)', 'Selection background must not be transparent');
        const log = page.locator('.n-log');
        for (const [label, included, excluded] of [
          ['信息', 'info fixture', 'error fixture'],
          ['警告', 'warning alias', 'info fixture'],
          ['错误', 'error fixture', 'warning fixture'],
          ['致命', 'fatal fixture', 'error fixture'],
          ['无级别', 'Pi Web listening', 'info fixture']
        ]) {
          await option(label).click();
          await page.waitForFunction(({ included, excluded }) => {
            const text = document.querySelector('.n-log').textContent;
            return text.includes(included) && !text.includes(excluded);
          }, { included, excluded });
          await select.click();
        }
        await option('全部').click();
        await page.evaluate(() => window.__emit({ logs: '[INFO] previous line' }));
        await page.waitForFunction(() => document.querySelector('.n-log').textContent.includes('previous line'));
        await page.evaluate(() => window.__log('[WARN] first streamed warning'));
        await select.click();
        await option('警告').click();
        await page.waitForFunction(() => document.querySelector('.n-log').textContent.includes('first streamed warning'));
        assert.ok(!(await log.textContent()).includes('previous line'));
        await select.click();
        await option('全部').click();
        await navigate('概览');
        await navigate('运行日志');
        assert.match(await select.textContent(), /全部/);
        const panel = await log.boundingBox();
        assert.ok(panel.height > 250 && panel.y + panel.height <= 780, 'Log must fit viewport');
      }
      await navigate('应用设置');
      const networkCard = page.locator('.n-card').filter({ has: page.locator('.n-card-header__main', { hasText: '网络与依赖源' }) });
      assert.equal(await networkCard.locator('input').count(), 1, 'Keep the original single proxy input');
      assert.equal(await networkCard.locator('.n-select').count(), 1, 'Keep the original registry selector only');
      assert.equal(await networkCard.getByRole('switch').count(), 0, 'Do not add proxy mode controls');
      assert.match(await networkCard.textContent(), /留空跟随系统代理，填写则使用自定义代理/);
      const proxyInput = networkCard.getByPlaceholder('留空跟随系统，或填写 http://127.0.0.1:7890');
      assert.equal(await proxyInput.inputValue(), '');
      await proxyInput.fill('http://127.0.0.1:7890');
      assert.equal(await proxyInput.inputValue(), 'http://127.0.0.1:7890');
      await proxyInput.fill('');
      assert.deepEqual((await page.locator('.n-card-header__main:visible').allTextContents()).map(text => text.trim()), ['网络与依赖源', '桌面与数据', '软件更新', '重置修复'], 'Keep the original settings without extra cache controls');
      const card = page.locator('.n-card').filter({ has: page.locator('.n-card-header__main', { hasText: '软件更新' }) });
      await card.scrollIntoViewIfNeeded();
      assert.equal(await card.locator('input').count(), 0);
      assert.equal(await card.getByRole('button').count(), 1);
      if (!inspectOnly) {
        const emit = patch => page.evaluate(patch => window.__emit(patch), patch);
        const update = async (status, extra = {}) => emit({ updates: { configured: true, status, version: '0.2.0', progress: 0, error: '', ...extra } });
        const clickAndCheck = async (name, action) => {
          await card.getByRole('button', { name, exact: true }).click();
          assert.equal(await page.evaluate(() => window.__calls.at(-1).action), action);
        };
        await clickAndCheck('检查更新', 'check-desktop-update');
        await card.getByText('正在检查…', { exact: true }).waitFor();
        await update('available');
        await clickAndCheck('下载 0.2.0', 'download-desktop-update');
        await update('downloading', { progress: 42 });
        await card.getByText('正在下载 42%', { exact: true }).waitFor();
        await update('downloaded');
        await clickAndCheck('重启并安装', 'install-desktop-update');
        await update('error', { error: '测试网络错误' });
        assert.equal(await card.getByRole('alert').textContent(), '测试网络错误');
        await update('current');
        await card.getByText('已是最新版本。', { exact: true }).waitFor();
        for (const status of ['idle', 'available', 'downloaded']) {
          await update(status);
          await emit({ runtime: { status: 'stopped', busy: true, error: '', progress: '维护', version: '0.17.0', latest: null, installed: true, startedAt: 0, pid: null, memoryBytes: null } });
          await page.waitForFunction(() => [...document.querySelectorAll('.n-card')].find(card => card.textContent.includes('软件更新')).querySelector('button').disabled);
        }
        await page.screenshot({ path: path.join(artifacts, `settings-${colorScheme}.png`) });
      }
      if (!inspectOnly) {
        await page.evaluate(() => window.__emit({ runtime: { status: 'stopped', busy: false, error: '', progress: '', version: '0.17.0', latest: null, installed: true, startedAt: 0, pid: null, memoryBytes: null }, backups: [{ id: 'backup-fixture', label: '测试快照', createdAt: Date.now(), bytes: 1024, version: '0.17.0', format: 1 }] }));
        await navigate('快照管理');
        await page.getByRole('button', { name: '创建快照', exact: true }).click();
        await page.getByPlaceholder('请输入快照名称').fill('无头测试快照');
        await page.getByRole('dialog').getByRole('button', { name: '创建快照', exact: true }).click();
        await page.waitForFunction(() => Boolean(window.__pending));
        await page.getByRole('status').filter({ hasText: '正在创建快照' }).waitFor();
        assert.equal(await page.getByRole('progressbar').count(), 0, 'No invented snapshot percentage');
        await page.evaluate(() => window.__emit({ runtime: { status: 'stopped', busy: true, error: '', progress: '正在打包会话', version: '0.17.0', latest: null, installed: true, startedAt: 0, pid: null, memoryBytes: null } }));
        await page.getByRole('status').filter({ hasText: '正在打包会话' }).waitFor();
        await navigate('概览');
        await navigate('快照管理');
        await page.getByRole('status').filter({ hasText: '正在打包会话' }).waitFor();
        await page.evaluate(() => { window.__emit({ runtime: { status: 'stopped', busy: false, error: '', progress: '', version: '0.17.0', latest: null, installed: true, startedAt: 0, pid: null, memoryBytes: null } }); window.__complete(); });
        await page.getByText('快照已创建', { exact: true }).waitFor();
        await page.getByRole('status').filter({ hasText: '正在创建快照' }).waitFor({ state: 'hidden' });
        await page.getByRole('button', { name: '还原', exact: true }).click();
        await page.getByRole('button', { name: '确认还原', exact: true }).click();
        await page.getByRole('status').filter({ hasText: '正在校验并还原快照' }).waitFor();
        await page.evaluate(() => window.__complete('restore fixture'));
        await page.getByText('restore fixture', { exact: true }).waitFor();
        await page.waitForFunction(() => ![...document.querySelectorAll('button')].find(button => button.textContent.trim() === '创建快照').disabled);
      }
      await context.close();
    }
    assert.deepEqual(errors, []);
    await fs.writeFile(path.join(artifacts, `${inspectOnly ? 'before' : 'result'}.json`), JSON.stringify({ ok: true, browserOnly: true, mockedIPC: true, results, errors }, null, 2));
    console.log(JSON.stringify({ ok: true, inspectOnly, artifacts, results: results.map(({ colorScheme, geometry, options }) => ({ colorScheme, geometry: { ...geometry, html: undefined }, options })) }, null, 2));
  } finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
