'use strict';

const { randomBytes } = require('node:crypto');
const http = require('node:http');
const https = require('node:https');
const { isIP } = require('node:net');
const { Server } = require('proxy-chain');

function sessionProxyConfig(proxy) {
  return proxy
    ? { mode: 'fixed_servers', proxyRules: proxy, proxyBypassRules: '<local>;127.0.0.1;localhost;[::1]' }
    : { mode: 'system' };
}

// Chromium returns a PAC-style ordered list, not a proxy URL. Never guess a
// localhost port or silently bypass a configured proxy when parsing fails.
function upstreamProxy(result) {
  const first = String(result).split(';')[0].trim();
  if (first === 'DIRECT') return null;
  const match = /^(PROXY|HTTP|HTTPS|SOCKS|SOCKS4|SOCKS5)\s+(\[[\da-f:.]+\]|[^\s:/@?#]+):(\d{1,5})$/i.exec(first);
  if (!match || Number(match[3]) < 1 || Number(match[3]) > 65535) throw new Error('系统代理返回了不支持的代理配置');
  const schemes = { PROXY: 'http', HTTP: 'http', HTTPS: 'https', SOCKS: 'socks4', SOCKS4: 'socks4', SOCKS5: 'socks5' };
  return new URL(`${schemes[match[1].toUpperCase()]}://${match[2]}:${match[3]}`).href;
}

function isLoopback(hostname) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return host === 'localhost' || host.endsWith('.localhost') || host === '::1' || (isIP(host) === 4 && host.startsWith('127.'));
}

class ProxyController {
  constructor({ settings, resolveProxy, logger }) {
    Object.assign(this, { settings, resolveProxy, logger });
    this.server = null;
    this.starting = null;
    this.address = '';
    this.password = randomBytes(32).toString('hex');
    // Explicit agents avoid inheriting unrelated proxy environment settings in
    // the desktop process when the OS resolver has selected DIRECT.
    this.httpAgent = new http.Agent();
    this.httpsAgent = new https.Agent();
  }
  async resolve(url) {
    if (isLoopback(url.hostname)) return null;
    let timer;
    try {
      const result = await Promise.race([
        this.resolveProxy(url.href),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('读取系统代理超时')), 10_000); }),
      ]);
      const upstream = upstreamProxy(result);
      if (upstream && this.address && new URL(upstream).host === new URL(this.address).host) throw new Error('系统代理不能指向应用自身');
      return upstream;
    } finally { clearTimeout(timer); }
  }
  async url() {
    // Explicit custom settings always win, including when a system proxy exists.
    if (this.settings.value.proxy) return this.settings.value.proxy;
    if (!this.starting) this.starting = this.listen().catch(error => { this.starting = null; throw error; });
    await this.starting;
    return this.address;
  }
  async listen() {
    // Child Node/npm/Git processes cannot use Electron sessions. Give them a
    // private loopback HTTP/CONNECT endpoint that resolves EACH destination via
    // Chromium, so PAC rules and system proxy changes aren't flattened into one
    // guessed global address. CONNECT carries encrypted traffic unchanged.
    const server = new Server({
      host: '127.0.0.1', port: 0,
      prepareRequestFunction: async ({ request, username, password, isHttp }) => {
        if (username !== 'pi' || password !== this.password) return { requestAuthentication: true };
        const target = new URL(isHttp ? request.url : `https://${request.url}/`);
        if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) throw new Error('代理请求地址无效');
        if (isLoopback(target.hostname) && target.port === String(server.port)) throw new Error('不能代理到应用自身');
        return { upstreamProxyUrl: await this.resolve(target), httpAgent: this.httpAgent, httpsAgent: this.httpsAgent };
      },
    });
    server.on('requestFailed', ({ error }) => this.logger.log(`系统代理请求失败：${error.message}`));
    // A server error after listen must not become an uncaught EventEmitter error.
    server.on('error', error => this.logger.log(`系统代理服务异常：${error.message}`));
    try { await server.listen(); }
    catch (error) { await server.close(true).catch(() => {}); throw error; }
    this.server = server;
    this.address = `http://pi:${this.password}@127.0.0.1:${server.port}`;
  }
  async close() {
    await this.starting;
    await this.server?.close(true);
    this.httpAgent.destroy();
    this.httpsAgent.destroy();
    this.server = null;
    this.starting = null;
    this.address = '';
  }
}

module.exports = { ProxyController, sessionProxyConfig, upstreamProxy };
