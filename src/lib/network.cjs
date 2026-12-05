'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { fetch: undiciFetch, ProxyAgent } = require('undici');
const { setTimeout: delay } = require('node:timers/promises');

function secureUrl(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('只允许从 HTTPS 地址下载');
  return url;
}

class Network {
  constructor(settings, logger, { proxyController, fetch = undiciFetch } = {}) {
    Object.assign(this, { settings, logger, proxyController, fetch });
    this.proxy = null;
    this.agent = null;
  }
  async dispatcher() {
    const proxy = this.proxyController ? await this.proxyController.url() : this.settings.value.proxy;
    if (proxy !== this.proxy) {
      this.agent?.close().catch(() => {});
      this.proxy = proxy;
      this.agent = proxy ? new ProxyAgent(proxy) : null;
    }
    return this.agent || undefined;
  }
  async request(url, { signal, timeout = 90_000 } = {}) {
    const signals = [AbortSignal.timeout(timeout)];
    if (signal) signals.push(signal);
    let current = secureUrl(url);
    let retries = 0;
    for (let redirect = 0; redirect < 6; redirect++) {
      const response = await this.fetch(current, {
        dispatcher: await this.dispatcher(), signal: AbortSignal.any(signals), redirect: 'manual',
        headers: { 'User-Agent': 'Pi-Web-Desktop', Accept: 'application/json, */*' },
      });
      if ([429, 502, 503, 504].includes(response.status) && retries < 2) {
        const retryAfter = response.headers.get('retry-after');
        const seconds = /^\d+$/.test(retryAfter || '') ? Number(retryAfter) : 2 ** retries * 2;
        await response.body?.cancel();
        this.logger.log(`下载源暂时不可用 (HTTP ${response.status})，稍后重试`);
        await delay(Math.min(seconds, 30) * 1000, undefined, { signal: AbortSignal.any(signals) });
        retries++;
        redirect--;
        continue;
      }
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location');
        await response.body?.cancel();
        if (!location) throw new Error('下载重定向地址缺失');
        current = secureUrl(new URL(location, current));
        continue;
      }
      if (!response.ok) { await response.body?.cancel(); throw new Error(`下载失败：HTTP ${response.status} (${current.hostname})`); }
      return response;
    }
    throw new Error('下载重定向次数过多');
  }
  async json(url, signal) {
    const response = await this.request(url, { signal });
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > 32 * 1024 * 1024) throw new Error('服务器返回数据过大');
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }
  async download(url, target, { sha256, signal, progress, maxBytes = 512 * 1024 * 1024 } = {}) {
    if (!/^[a-f0-9]{64}$/.test(sha256 || '')) throw new Error('下载缺少可信 SHA-256 校验值');
    await fs.mkdir(path.dirname(target), { recursive: true });
    const temp = target + '.part';
    const response = await this.request(url, { signal, timeout: 15 * 60_000 });
    const total = Number(response.headers.get('content-length')) || 0;
    if (total > maxBytes) { await response.body?.cancel(); throw new Error('下载文件过大'); }
    const hash = crypto.createHash('sha256');
    let received = 0;
    let reported = 0;
    const handle = await fs.open(temp, 'w', 0o600);
    let completed = false;
    try {
      for await (const chunk of response.body) {
        received += chunk.length;
        if (received > maxBytes) throw new Error('下载超过大小限制');
        hash.update(chunk);
        await handle.writeFile(chunk);
        if (Date.now() - reported > 300) { progress?.(received, total); reported = Date.now(); }
      }
      if (hash.digest('hex') !== sha256) throw new Error('下载校验失败，请重试或更换网络');
      await handle.sync();
      completed = true;
    } finally {
      await handle.close();
      if (!completed) await fs.rm(temp, { force: true }).catch(() => {});
    }
    await fs.rename(temp, target);
    progress?.(received, total);
    return target;
  }
  async close() { await this.agent?.close(); }
}

module.exports = { Network, secureUrl };
