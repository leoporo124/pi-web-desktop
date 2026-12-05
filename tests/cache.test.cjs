'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { npmCacheEnvironment, cleanupInstalledUpdate } = require('../src/lib/cache.cjs');
const { Runtime } = require('../src/lib/runtime.cjs');
const { DEFAULTS } = require('../src/lib/settings.cjs');
const { writeJson } = require('../src/lib/files.cjs');
const exec = promisify(execFile);
const logger = { log() {} };

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pi-cache-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}
async function file(root, relative, contents = 'preserved') {
  const target = path.join(root, relative);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, contents);
  return target;
}

function withoutNpmCache(env) {
  return Object.fromEntries(Object.entries(env).filter(([key]) => !/^npm_config_cache$/i.test(key)));
}

test('npm cache inherits user settings and only removes the obsolete application override', () => {
  const root = path.resolve('cache-fixture');
  const legacy = path.join(root, 'cache', 'npm');
  const custom = path.resolve('custom-cache');
  assert.deepEqual(npmCacheEnvironment({ OTHER: 'value' }, root), { OTHER: 'value' });
  for (const key of ['npm_config_cache', 'NPM_CONFIG_CACHE', 'Npm_Config_Cache']) {
    const inherited = { [key]: legacy + path.sep, OTHER: 'value' };
    assert.deepEqual(npmCacheEnvironment(inherited, root), { OTHER: 'value' });
    assert.equal(inherited[key], legacy + path.sep, 'Parent environment is never modified');
    assert.deepEqual(npmCacheEnvironment({ [key]: custom }, root), { [key]: custom });
    assert.deepEqual(npmCacheEnvironment({ [key]: legacy + '-other' }, root), { [key]: legacy + '-other' });
  }
  assert.deepEqual(npmCacheEnvironment({ npm_config_cache: legacy, NPM_CONFIG_CACHE: custom }, root), { NPM_CONFIG_CACHE: custom });
  if (process.platform === 'win32') assert.deepEqual(npmCacheEnvironment({ NPM_CONFIG_CACHE: legacy.toUpperCase() }, root), {});
});

test('runtime children no longer create a second npm cache and retain custom overrides', async () => {
  const saved = { ...process.env };
  const root = path.resolve('runtime-cache-fixture');
  const runtime = new Runtime({ root, settings: { value: DEFAULTS }, logger });
  try {
    for (const key of Object.keys(process.env)) if (/^npm_config_cache$/i.test(key)) delete process.env[key];
    assert.ok(!Object.keys(await runtime.env()).some(key => /^npm_config_cache$/i.test(key)));
    process.env.NPM_CONFIG_CACHE = path.join(root, 'cache', 'npm');
    assert.ok(!Object.keys(await runtime.env()).some(key => /^npm_config_cache$/i.test(key)));
    process.env.NPM_CONFIG_CACHE = path.resolve('user-cache');
    const env = await runtime.env();
    assert.equal(Object.entries(env).find(([key]) => /^npm_config_cache$/i.test(key))[1], path.resolve('user-cache'));
    assert.equal(env.PI_CODING_AGENT_DIR, path.join(root, 'agent'));
    assert.equal(env.npm_config_registry, DEFAULTS.registry);
  } finally {
    for (const key of Object.keys(process.env)) if (/^npm_config_cache$/i.test(key)) delete process.env[key];
    for (const [key, value] of Object.entries(saved)) if (/^npm_config_cache$/i.test(key)) process.env[key] = value;
  }
});

test('runtime maintenance ignores inherited npm prefix overrides', async () => {
  const saved = { ...process.env };
  const root = path.resolve('runtime-prefix-fixture');
  const runtime = new Runtime({ root, settings: { value: DEFAULTS }, logger });
  try {
    for (const key of Object.keys(process.env)) {
      if (/^npm_config_(cache|prefix)$/i.test(key)) delete process.env[key];
    }
    process.env.NPM_CONFIG_PREFIX = path.join(root, 'tools', 'node-24.22.3');
    const env = await runtime.env();
    assert.equal(Object.keys(env).some(key => /^npm_config_prefix$/i.test(key)), false);
  } finally {
    for (const key of Object.keys(process.env)) {
      if (/^npm_config_(cache|prefix)$/i.test(key)) delete process.env[key];
    }
    for (const [key, value] of Object.entries(saved)) {
      if (/^npm_config_(cache|prefix)$/i.test(key)) process.env[key] = value;
    }
  }
});

test('runtime service keeps its private Node while embedded terminals prefer system Node', async t => {
  const root = await fixture(t);
  const runtime = new Runtime({ root, settings: { value: DEFAULTS }, logger });
  const systemNodeDirectory = path.join(root, 'system-node');
  runtime.findSystemNodeDirectory = async () => systemNodeDirectory;
  const privateNode = path.join(root, 'tools', 'node-24.22.3');
  const serviceEnv = await runtime.env();
  const terminalEnv = await runtime.env({}, { systemNodeFirst: true });
  const servicePath = serviceEnv.Path || serviceEnv.PATH;
  const terminalPath = terminalEnv.Path || terminalEnv.PATH;
  assert.equal(servicePath.split(path.delimiter)[0], privateNode);
  assert.equal(terminalPath.split(path.delimiter)[0], systemNodeDirectory);
  assert.ok(terminalPath.toLowerCase().lastIndexOf(privateNode.toLowerCase()) > 0);
  assert.equal(terminalEnv.npm_config_prefix, undefined);
  assert.equal(terminalEnv.NPM_CONFIG_PREFIX, undefined);
});

test('real npm resolves the same default cache, inherited custom cache and user npmrc', async t => {
  const root = await fixture(t);
  const npm = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  try { await fs.access(npm); } catch { t.skip('npm is not installed next to this Node executable'); return; }
  const userconfig = await file(root, 'user.npmrc', '');
  const globalconfig = await file(root, 'global.npmrc', '');
  const base = withoutNpmCache({ ...process.env, LOCALAPPDATA: path.join(root, 'local'), HOME: root, USERPROFILE: root });
  const resolveCache = async env => (await exec(process.execPath, [npm, 'config', 'get', 'cache', '--userconfig', userconfig, '--globalconfig', globalconfig, '--logs-max=0'], { cwd: root, env, windowsHide: true })).stdout.trim();
  const normal = await resolveCache(base);
  const inherited = { ...base, npm_config_cache: path.join(root, 'cache', 'npm') };
  assert.equal(await resolveCache(npmCacheEnvironment(inherited, root)), normal);
  const custom = path.join(root, 'custom');
  assert.equal(await resolveCache(npmCacheEnvironment({ ...base, NPM_CONFIG_CACHE: custom }, root)), custom);
  await fs.writeFile(userconfig, `cache=${custom.replaceAll('\\', '/')}\n`);
  assert.equal(await resolveCache(npmCacheEnvironment(inherited, root)), custom);
});

async function updateFixture(root, version = '0.1.14', extra = {}) {
  const contents = Buffer.from('fixture installer');
  const sha512 = createHash('sha512').update(contents).digest('base64');
  const name = `Pi-Web-${version}-windows-x64-setup.exe`;
  await file(root, `pending/${name}`, contents);
  await file(root, 'installer.exe', contents);
  await writeJson(path.join(root, 'pending', 'update-info.json'), { fileName: name, sha512, ...extra });
  return name;
}

test('completed update cleanup removes only the checksum-matched installed copies', async t => {
  const root = await fixture(t);
  const name = await updateFixture(root);
  await file(root, 'pending/unknown.exe');
  await cleanupInstalledUpdate(root, '0.1.14', logger);
  for (const relative of ['installer.exe', `pending/${name}`, 'pending/update-info.json']) await assert.rejects(fs.access(path.join(root, relative)), { code: 'ENOENT' });
  assert.equal(await fs.readFile(path.join(root, 'pending', 'unknown.exe'), 'utf8'), 'preserved');
  await cleanupInstalledUpdate(root, '0.1.14', logger);
});

test('newer pending updates, corrupt metadata and mismatched hashes are never deleted', async t => {
  for (const extra of [{}, { fileName: '../installer.exe' }, { fileName: 'C:\\installer.exe' }, { sha512: 'incorrect' }]) {
    const root = await fixture(t);
    const name = await updateFixture(root, '0.1.15', extra);
    await cleanupInstalledUpdate(root, '0.1.14', logger);
    await fs.access(path.join(root, 'pending', name));
    await fs.access(path.join(root, 'installer.exe'));
  }
  const root = await fixture(t);
  const name = await updateFixture(root, '0.1.13', { sha512: 'incorrect' });
  await cleanupInstalledUpdate(root, '0.1.14', logger);
  await fs.access(path.join(root, 'pending', name));
  await fs.writeFile(path.join(root, 'pending', 'update-info.json'), 'not json');
  await cleanupInstalledUpdate(root, '0.1.14', logger);
  await fs.access(path.join(root, 'installer.exe'));
});

test('update cleanup preserves a different cached installer and rejects pending junctions', async t => {
  const root = await fixture(t);
  const name = await updateFixture(root, '0.1.13');
  await fs.writeFile(path.join(root, 'installer.exe'), 'different installer');
  await cleanupInstalledUpdate(root, '0.1.14', logger);
  assert.equal(await fs.readFile(path.join(root, 'installer.exe'), 'utf8'), 'different installer');
  await assert.rejects(fs.access(path.join(root, 'pending', name)), { code: 'ENOENT' });
  const linked = await fixture(t);
  const outside = await fixture(t);
  const outsideName = await updateFixture(outside);
  await fs.symlink(path.join(outside, 'pending'), path.join(linked, 'pending'), process.platform === 'win32' ? 'junction' : 'dir');
  await cleanupInstalledUpdate(linked, '0.1.14', logger);
  await fs.access(path.join(outside, 'pending', outsideName));
});
