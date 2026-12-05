'use strict';

const { readJson, writeJson } = require('./files.cjs');
const { DEFAULT_UPDATE_FEED, OLD_DEFAULT_UPDATE_FEED } = require('./release-source.cjs');

const DEFAULTS = Object.freeze({
  registry: 'https://registry.npmjs.org',
  proxy: '',
  updateFeed: DEFAULT_UPDATE_FEED,
  closeToTray: true,
  notificationsEnabled: true,
  webPassword: '',
});

function validateSettings(input) {
  const result = {};
  for (const key of ['registry', 'proxy', 'updateFeed']) {
    if (typeof input[key] !== 'string') throw new Error('设置格式无效');
    result[key] = input[key].trim().replace(/\/$/, '');
  }
  // Migrate the old built-in address without changing user-defined feeds.
  if (!result.updateFeed || result.updateFeed === OLD_DEFAULT_UPDATE_FEED) result.updateFeed = DEFAULT_UPDATE_FEED;
  const registry = new URL(result.registry);
  if (registry.protocol !== 'https:' || registry.username || registry.password || registry.search || registry.hash) {
    throw new Error('npm 源必须为不含凭据和查询参数的 HTTPS 地址');
  }
  if (result.proxy) {
    const proxy = new URL(result.proxy);
    if (!['http:', 'https:'].includes(proxy.protocol) || !proxy.hostname || proxy.search || proxy.hash || (proxy.pathname !== '/' && proxy.pathname !== '')) {
      throw new Error('代理请填写 HTTP 或 HTTPS 代理地址，例如 http://127.0.0.1:7890');
    }
  }
  if (result.updateFeed) {
    const feed = new URL(result.updateFeed);
    if (feed.protocol !== 'https:' || feed.username || feed.password || feed.search || feed.hash) {
      throw new Error('软件更新源必须为不含凭据和查询参数的 HTTPS 目录地址');
    }
  }
  result.closeToTray = input.closeToTray !== false;
  if (input.notificationsEnabled !== undefined && typeof input.notificationsEnabled !== 'boolean') throw new Error('通知开关格式无效');
  result.notificationsEnabled = input.notificationsEnabled !== false;
  result.webPassword = input.webPassword === undefined ? '' : input.webPassword;
  if (typeof result.webPassword !== 'string' || result.webPassword.length > 256 || /[\x00-\x1f\x7f]/.test(result.webPassword)) {
    throw new Error('访问密码最多 256 个字符，不能包含换行或控制字符');
  }
  return result;
}

class Settings {
  constructor(file, passwordStorage) { this.file = file; this.passwordStorage = passwordStorage; this.value = { ...DEFAULTS }; }
  snapshot() {
    const { webPassword, ...settings } = this.value;
    return { ...settings, webPasswordSet: Boolean(webPassword) };
  }
  async load() {
    const stored = await readJson(this.file, {});
    const webPassword = stored.webPasswordEncrypted ? this.passwordStorage.decrypt(stored.webPasswordEncrypted) : '';
    this.value = validateSettings({ ...DEFAULTS, ...stored, webPassword });
    return this.value;
  }
  async save(input) {
    const next = validateSettings(input);
    const { webPassword, ...stored } = next;
    // The desktop supplies Windows DPAPI via Electron safeStorage. Never write
    // the login password as plain text or include it in routine state events.
    const webPasswordEncrypted = webPassword ? this.passwordStorage.encrypt(webPassword) : '';
    await writeJson(this.file, { ...stored, webPasswordEncrypted });
    this.value = next;
    return next;
  }
}

module.exports = { Settings, DEFAULTS, validateSettings };
