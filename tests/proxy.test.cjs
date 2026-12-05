'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const vm = require('node:vm');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { Server } = require('proxy-chain');
const { ProxyAgent, fetch } = require('undici');
const { ProxyController, sessionProxyConfig, upstreamProxy } = require('../src/lib/proxy.cjs');
const { Network } = require('../src/lib/network.cjs');
const { Runtime } = require('../src/lib/runtime.cjs');
const { DEFAULTS } = require('../src/lib/settings.cjs');

const logger = { log() {} };
const exec = promisify(execFile);

function controller(t, resolveProxy, proxy = '') {
  const settings = { value: { ...DEFAULTS, proxy } };
  const instance = new ProxyController({ settings, resolveProxy, logger });
  t.after(() => instance.close());
  return { instance, settings };
}

async function upstream(t, body) {
  const origin = http.createServer((_request, response) => response.end(body));
  const server = new Server({ host: '127.0.0.1', port: 0, prepareRequestFunction: ({ isHttp }) => isHttp
    ? { customResponseFunction: () => ({ statusCode: 200, body }) }
    : { customConnectServer: origin } });
  await server.listen();
  t.after(() => server.close(true));
  return `PROXY 127.0.0.1:${server.port}`;
}

async function proxyFetch(t, address, url) {
  const dispatcher = new ProxyAgent({ uri: address, proxyTunnel: false });
  t.after(() => dispatcher.close());
  const response = await fetch(url, { dispatcher, signal: AbortSignal.timeout(5000) });
  return { status: response.status, text: await response.text() };
}

test('empty setting selects system for Electron sessions; custom setting keeps fixed rules and local bypass', () => {
  assert.deepEqual(sessionProxyConfig(''), { mode: 'system' });
  const config = sessionProxyConfig('http://127.0.0.1:7890');
  assert.equal(config.mode, 'fixed_servers');
  assert.equal(config.proxyRules, 'http://127.0.0.1:7890');
  for (const host of ['127.0.0.1', 'localhost', '[::1]']) assert.ok(config.proxyBypassRules.includes(host));
});

test('main applies system/custom proxy to management, workspace and updater without closing active connections', async () => {
  const source = await fs.readFile(path.join(__dirname, '..', 'src', 'main.cjs'), 'utf8');
  const code = source.match(/async function applyProxy\(\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(code);
  const calls = [];
  const sessions = new Map();
  const get = name => {
    if (!sessions.has(name)) sessions.set(name, { setProxy: async config => calls.push({ name, config }), closeAllConnections() { throw new Error('must not interrupt active requests'); } });
    return sessions.get(name);
  };
  const settings = { value: { proxy: '' } };
  const context = vm.createContext({ settings, sessionProxyConfig, session: { defaultSession: get('default'), fromPartition: get } });
  vm.runInContext(code, context);
  for (const proxy of ['', 'http://127.0.0.1:7890', '']) {
    calls.length = 0;
    settings.value.proxy = proxy;
    await context.applyProxy();
    assert.deepEqual(calls.map(item => item.name), ['default', 'persist:pi-workspace', 'electron-updater']);
    for (const item of calls) assert.deepEqual(item.config, sessionProxyConfig(proxy));
  }
});

test('PAC results preserve the primary route, support HTTP/HTTPS/SOCKS and reject malformed values', () => {
  assert.equal(upstreamProxy('DIRECT'), null);
  assert.equal(upstreamProxy(' DIRECT ; PROXY unused:1234'), null);
  for (const [result, expected] of [
    ['PROXY 127.0.0.1:7890; DIRECT', 'http://127.0.0.1:7890/'],
    ['HTTP proxy.example:8080', 'http://proxy.example:8080/'],
    ['HTTPS proxy.example:8443', 'https://proxy.example:8443/'],
    ['SOCKS proxy.example:1080', 'socks4://proxy.example:1080'],
    ['SOCKS4 proxy.example:1080', 'socks4://proxy.example:1080'],
    ['SOCKS5 [::1]:1080', 'socks5://[::1]:1080'],
  ]) assert.equal(upstreamProxy(result), expected);
  for (const result of ['', undefined, 'INVALID', 'QUIC proxy:443; DIRECT', 'PROXY user:pass@host:80', 'PROXY host:0', 'PROXY host:65536', 'PROXY host:80/path']) {
    assert.throws(() => upstreamProxy(result));
  }
});

test('custom proxy wins without starting a relay or reading system settings; clearing it restores system mode', async t => {
  let reads = 0;
  const { instance, settings } = controller(t, async () => { reads++; return 'DIRECT'; }, 'http://custom.invalid:1234');
  assert.equal(await instance.url(), 'http://custom.invalid:1234');
  assert.equal(instance.server, null);
  assert.equal(reads, 0);
  settings.value.proxy = '';
  const urls = await Promise.all([instance.url(), instance.url(), instance.url()]);
  assert.equal(new Set(urls).size, 1);
  const url = new URL(urls[0]);
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.username, 'pi');
  assert.equal(url.password.length, 64);
  assert.equal(instance.server.server.address().address, '127.0.0.1');
  assert.equal(settings.value.proxy, '');
  assert.equal(await instance.resolve(new URL('https://direct.example/')), null);
  assert.equal(reads, 1);
});

test('system relay authenticates clients and resolves every HTTP destination, including changed system routes', async t => {
  const first = await upstream(t, 'first system proxy');
  const second = await upstream(t, 'new system proxy');
  let route = first;
  const targets = [];
  const { instance } = controller(t, async url => { targets.push(url); return route; });
  const address = await instance.url();
  const anonymous = new URL(address);
  anonymous.username = anonymous.password = '';
  await assert.rejects(proxyFetch(t, anonymous.href, 'http://pac.example/secret'), error => /407/.test(error.cause?.message));
  assert.deepEqual(targets, []);
  assert.deepEqual(await proxyFetch(t, address, 'http://pac.example/a?q=1'), { status: 200, text: 'first system proxy' });
  route = second;
  assert.deepEqual(await proxyFetch(t, address, 'http://other.example/b'), { status: 200, text: 'new system proxy' });
  assert.deepEqual(targets, ['http://pac.example/a?q=1', 'http://other.example/b']);
});

test('loopback workbench requests bypass system resolution; recursive routes are refused', async t => {
  const server = http.createServer((_request, response) => response.end('local workbench'));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const { instance } = controller(t, async () => { throw new Error('must not resolve loopback'); });
  const address = await instance.url();
  assert.equal((await proxyFetch(t, address, `http://127.0.0.1:${server.address().port}/`)).text, 'local workbench');
  assert.ok((await proxyFetch(t, address, `http://127.0.0.1:${instance.server.port}/`)).status >= 400);
  instance.resolveProxy = async () => `PROXY 127.0.0.1:${instance.server.port}`;
  await assert.rejects(instance.resolve(new URL('https://external.example/')), /自身/);
});

test('system resolver errors fail closed, rather than silently making a direct connection', async t => {
  let connections = 0;
  const { instance } = controller(t, async () => { throw new Error('system configuration unavailable'); });
  instance.httpAgent.createConnection = () => { connections++; throw new Error('must not connect directly'); };
  await instance.url();
  await assert.rejects(instance.resolve(new URL('http://external.example/')), /configuration unavailable/);
  const result = await proxyFetch(t, instance.address, 'http://external.example/');
  assert.ok(result.status >= 400);
  assert.equal(connections, 0);
});

test('CONNECT tunnels use the target host system rule and forward bytes without TLS interception', async t => {
  const upstreamServer = http.createServer();
  const sockets = new Set();
  upstreamServer.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  const tunnels = [];
  upstreamServer.on('connect', (request, socket) => {
    tunnels.push(request.url);
    socket.end('HTTP/1.1 200 Connection Established\r\n\r\nunchanged tunnel bytes');
  });
  await new Promise(resolve => upstreamServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { for (const socket of sockets) socket.destroy(); upstreamServer.close(resolve); }));
  const targets = [];
  const { instance } = controller(t, async url => { targets.push(url); return `PROXY 127.0.0.1:${upstreamServer.address().port}`; });
  const address = new URL(await instance.url());
  const result = await new Promise((resolve, reject) => {
    const request = http.request({
      hostname: address.hostname, port: address.port, method: 'CONNECT', path: 'nodejs.org:443',
      headers: { 'Proxy-Authorization': `Basic ${Buffer.from(`pi:${address.password}`).toString('base64')}` },
    });
    request.setTimeout(5000, () => request.destroy(new Error('test tunnel timeout')));
    request.on('error', reject);
    request.on('connect', (response, socket, head) => {
      const chunks = [head];
      socket.on('data', chunk => chunks.push(chunk));
      socket.on('error', reject);
      socket.on('end', () => { socket.destroy(); resolve({ status: response.statusCode, body: Buffer.concat(chunks).toString() }); });
    });
    request.end();
  });
  assert.deepEqual(result, { status: 200, body: 'unchanged tunnel bytes' });
  assert.deepEqual(tunnels, ['nodejs.org:443']);
  assert.deepEqual(targets, ['https://nodejs.org/']);
});

test('runtime injects the effective proxy only into children and clears inherited conflicting variants', async t => {
  const route = await upstream(t, 'child used system proxy');
  const { instance, settings } = controller(t, async () => route);
  const runtime = new Runtime({ root: 'unused-proxy-test', settings, logger, proxyController: instance });
  const inherited = { ...process.env };
  const env = await runtime.env();
  assert.equal(env.HTTP_PROXY, await instance.url());
  assert.equal(env.HTTPS_PROXY, env.HTTP_PROXY);
  assert.equal(env.npm_config_proxy, env.HTTP_PROXY);
  assert.equal(env.npm_config_https_proxy, env.HTTP_PROXY);
  assert.equal(env.NODE_USE_ENV_PROXY, '1');
  assert.equal(env.NO_PROXY, 'localhost,127.0.0.1,::1');
  assert.deepEqual({ ...process.env }, inherited);
  // A real, isolated child Node verifies startup-time proxy configuration.
  const { stdout } = await exec(process.execPath, ['-e', "fetch('http://child.example/proxy-check').then(r => r.text()).then(console.log)"], { env, timeout: 10_000, windowsHide: true });
  assert.equal(stdout.trim(), 'child used system proxy');
  settings.value.proxy = 'http://custom.invalid:9876';
  assert.equal((await runtime.env()).HTTPS_PROXY, 'http://custom.invalid:9876');
});

test('network dispatcher follows system/custom changes without changing download security', async t => {
  const { instance, settings } = controller(t, async () => 'DIRECT');
  const seen = [];
  const body = Buffer.from('verified download fixture');
  const network = new Network(settings, logger, { proxyController: instance, fetch: async (url, options) => {
    seen.push({ url: url.href, dispatcher: options.dispatcher });
    if (url.hostname === 'nodejs.org') return new Response(null, { status: 302, headers: { location: 'https://cdn.example/node.zip' } });
    return new Response(body);
  } });
  t.after(() => network.close());
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pi-proxy-download-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const target = path.join(root, 'node.zip');
  const sha256 = createHash('sha256').update(body).digest('hex');
  await network.download('https://nodejs.org/node.zip', target, { sha256 });
  assert.deepEqual(await fs.readFile(target), body);
  assert.deepEqual(seen.map(item => item.url), ['https://nodejs.org/node.zip', 'https://cdn.example/node.zip']);
  assert.ok(seen.every(item => item.dispatcher === network.agent));
  const previous = network.agent;
  settings.value.proxy = 'http://127.0.0.1:9876';
  assert.notEqual(await network.dispatcher(), previous);
  assert.equal(network.proxy, settings.value.proxy);
  settings.value.proxy = '';
  await network.dispatcher();
  assert.equal(network.proxy, instance.address);
  await assert.rejects(network.download('https://cdn.example/bad', path.join(root, 'bad'), { sha256: '0'.repeat(64) }), /校验失败/);
  await assert.rejects(fs.access(path.join(root, 'bad.part')), { code: 'ENOENT' });
  await assert.rejects(network.download('https://cdn.example/large', path.join(root, 'large'), { sha256, maxBytes: 1 }), /大小限制/);
  await assert.rejects(network.download('https://cdn.example/no-hash', target), /SHA-256/);
  for (const location of ['http://insecure.example/a', 'https://user:pass@secret.example/a', 'file:///C:/data']) {
    network.fetch = async () => new Response(null, { status: 302, headers: { location } });
    await assert.rejects(network.request('https://redirect.example/a'), /HTTPS/);
  }
});

test('network cancellation still applies through the system dispatcher', async t => {
  const { instance, settings } = controller(t, async () => 'DIRECT');
  const network = new Network(settings, logger, { proxyController: instance, fetch: async (_url, { signal }) => { signal.throwIfAborted(); return new Response('ok'); } });
  t.after(() => network.close());
  const abort = new AbortController();
  abort.abort(new Error('cancelled fixture'));
  await assert.rejects(network.request('https://download.example/', { signal: abort.signal }), /cancelled fixture/);
});

test('saving or clearing a proxy refuses busy tasks and only restarts an idle service', async () => {
  const settings = { value: { ...DEFAULTS }, async save(value) { this.value = { ...value }; } };
  const runtime = new Runtime({ root: 'unused-proxy-test', settings, logger });
  runtime.status = 'running';
  const events = [];
  runtime.requireIdle = async () => { throw new Error('task active'); };
  runtime.stopInternal = async () => { events.push('stop'); };
  runtime.startInternal = async () => { events.push('start'); };
  const next = { ...settings.value, proxy: 'http://127.0.0.1:7890' };
  await assert.rejects(runtime.configure(next, async () => events.push('apply')), /task active/);
  assert.equal(settings.value.proxy, '');
  assert.deepEqual(events, []);
  runtime.requireIdle = async () => {};
  await runtime.configure(next, async () => events.push('apply'));
  assert.deepEqual(events, ['stop', 'apply', 'start']);
  events.length = 0;
  await runtime.configure({ ...next, proxy: '' }, async () => events.push('system'));
  assert.deepEqual(events, ['stop', 'system', 'start']);
});
