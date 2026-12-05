'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { Backups } = require('../src/lib/backups.cjs');
const { Runtime } = require('../src/lib/runtime.cjs');
const { exists, readJson, writeJson } = require('../src/lib/files.cjs');
const { DEFAULTS } = require('../src/lib/settings.cjs');

const old = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
const version = '0.17.0';
const logger = { log() {} };

async function writeSlot(directory, slotVersion = version) {
  await writeJson(path.join(directory, 'package.json'), { private: true, dependencies: { '@agegr/pi-web': slotVersion } });
}

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pi-desktop-retention-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const backups = new Backups(root, logger);
  const agentFile = path.join(root, 'agent', 'state.txt');
  const runtime = new Runtime({ root, backups, logger, settings: { value: DEFAULTS }, network: {} });
  runtime.validate = async (directory, slotVersion) => {
    assert.equal((await readJson(path.join(directory, 'package.json'))).dependencies['@agegr/pi-web'], slotVersion);
  };
  const active = { slot: randomUUID(), version };
  await writeSlot(runtime.slotDirectory(active.slot));
  await writeJson(runtime.activeFile, active);
  await fs.mkdir(backups.agent);
  await fs.writeFile(agentFile, 'current');
  return { root, backups, runtime, active, agentFile };
}

async function snapshot(backups, createdAt, { automatic = true, label = '更新前自动备份', slotVersion = version } = {}) {
  const item = { ...await backups.create(slotVersion, label, { automatic }), createdAt };
  await writeJson(backups.item(item.id).meta, item);
  return item;
}

async function snapshotIds(backups) {
  return (await backups.list()).map(item => item.id).sort();
}

test('snapshot retention preserves manual, unmarked, invalid and linked records', async t => {
  const { root, backups } = await fixture(t);
  const manual = await backups.create(version, '更新前自动备份');
  const legacy = await snapshot(backups, 1, { automatic: false });
  const oldest = await snapshot(backups, 2, { label: '像手动名称' });
  const newer = await snapshot(backups, 3);
  const newest = await snapshot(backups, 4);
  const invalid = await snapshot(backups, 5);
  await fs.appendFile(backups.item(invalid.id).archive, 'extra');
  const linked = await snapshot(backups, 6);
  const otherDir = path.join(root, 'elsewhere');
  const linkedMeta = backups.item(linked.id).meta;
  await fs.mkdir(otherDir);
  await fs.rename(linkedMeta, path.join(otherDir, 'meta.json'));
  await fs.symlink(otherDir, linkedMeta, 'junction');

  await backups.pruneAutomatic();

  assert.deepEqual(await snapshotIds(backups), [manual.id, legacy.id, newer.id, newest.id, invalid.id].sort());
  for (const file of Object.values(backups.item(oldest.id))) assert.equal(await exists(file), false);
  assert.equal(await exists(backups.item(linked.id).archive), true);
  assert.equal((await fs.lstat(linkedMeta)).isSymbolicLink(), true);
  assert.equal((await readJson(path.join(otherDir, 'meta.json'))).id, linked.id);
});

test('startup cleans old app slots and stages, not active, fresh, unknown or linked paths', async t => {
  const { root, runtime, active } = await fixture(t);
  async function slot(name) {
    const directory = path.join(runtime.runtimes, name);
    await writeSlot(directory);
    await fs.utimes(path.join(directory, 'package.json'), old, old);
    await fs.utimes(directory, old, old);
    return directory;
  }
  const obsolete = await slot(randomUUID());
  const retired = path.join(runtime.runtimes, `retired-${randomUUID()}`);
  await fs.mkdir(retired); // Retried even when the manifest was already removed.
  const activeDir = await slot(active.slot);
  const fresh = await slot(randomUUID());
  await fs.utimes(fresh, new Date(), new Date());
  const unknownName = await slot('my-runtime');
  const unknownContents = await slot(randomUUID());
  await fs.writeFile(path.join(unknownContents, 'keep.txt'), 'personal');
  await fs.utimes(unknownContents, old, old);
  const external = path.join(root, 'elsewhere');
  await writeSlot(external);
  const junction = runtime.slotDirectory(randomUUID());
  await fs.symlink(external, junction, 'junction');
  const nested = await slot(randomUUID());
  await fs.symlink(external, path.join(nested, 'node_modules'), 'junction');
  await fs.utimes(nested, old, old);

  async function stage(name, file, age = old) {
    const directory = path.join(root, 'tools', name);
    await fs.mkdir(directory, { recursive: true });
    const target = path.join(directory, file);
    await fs.writeFile(target, 'payload');
    await fs.utimes(target, age, age);
    await fs.utimes(directory, old, old);
    return directory;
  }
  const nodeStage = await stage(`node-stage-${randomUUID()}`, 'node.zip.part');
  const gitStage = await stage(`git-stage-${randomUUID()}`, 'git.exe');
  const freshStage = await stage(`node-stage-${randomUUID()}`, 'node.zip', new Date());
  const unknownStage = await stage(`git-stage-${randomUUID()}`, 'personal.txt');
  const stableTool = await stage('git', 'git.exe');
  const linkedStage = path.join(root, 'tools', `git-stage-${randomUUID()}`);
  await fs.symlink(external, linkedStage, 'junction');

  await runtime.init();

  for (const file of [obsolete, retired, nodeStage, gitStage]) assert.equal(await exists(file), false, file);
  for (const file of [activeDir, fresh, unknownName, unknownContents, external, junction, nested, freshStage, unknownStage, stableTool, linkedStage]) {
    assert.equal(await exists(file), true, file);
  }
});

test('startup does not prune or sweep with invalid active state or unresolved journals', async t => {
  const { root, runtime, backups, active } = await fixture(t);
  const automatic = await Promise.all([1, 2, 3].map(async time => (await snapshot(backups, time)).id));
  const retired = path.join(runtime.runtimes, `retired-${randomUUID()}`);
  await fs.mkdir(retired);
  const assertPreserved = async () => {
    assert.equal(await exists(retired), true);
    assert.deepEqual(await snapshotIds(backups), automatic.sort());
  };

  await writeJson(runtime.activeFile, { ...active, version: 'broken' });
  await assert.rejects(runtime.init(), /版本记录无效/);
  await assertPreserved();
  await writeJson(runtime.activeFile, active);

  await writeJson(backups.journal, { token: randomUUID(), phase: 'unknown' });
  await assert.rejects(runtime.init(), /恢复记录无效/);
  await assertPreserved();
  await fs.unlink(backups.journal);

  const candidate = { slot: randomUUID(), version: '0.18.0' };
  const missingBackup = randomUUID();
  await writeJson(runtime.journalFile, { previous: active, candidate, backupId: missingBackup });
  await assert.rejects(runtime.init(), /备份校验失败/);
  await assert.rejects(runtime.install(), /未完成的恢复记录/);
  assert.equal((await readJson(runtime.journalFile)).backupId, missingBackup);
  await assertPreserved();

  await fs.unlink(runtime.journalFile);
  // A redirected tools directory is never traversed.
  const outside = path.join(root, 'outside-tools');
  const stage = path.join(outside, `node-stage-${randomUUID()}`);
  await fs.mkdir(stage, { recursive: true });
  await fs.utimes(stage, old, old);
  await fs.symlink(outside, path.join(root, 'tools'), 'junction');
  await runtime.exclusive(() => runtime.init()); // In-process rollback isn't startup.
  await assertPreserved();
  await runtime.init();
  assert.equal(await exists(retired), false);
  assert.equal(await exists(stage), true);
  assert.equal((await snapshotIds(backups)).length, 2);
});

test('cleanup failures are retried without losing the association to old files', async t => {
  const { runtime, backups } = await fixture(t);
  const slot = randomUUID();
  const obsolete = runtime.slotDirectory(slot);
  const retired = path.join(runtime.runtimes, `retired-${slot}`);
  await writeSlot(obsolete);
  await fs.utimes(path.join(obsolete, 'package.json'), old, old);
  await fs.utimes(obsolete, old, old);
  const item = await snapshot(backups, 1);
  const files = backups.item(item.id);
  await snapshot(backups, 2);
  await snapshot(backups, 3);
  const rm = fs.rm;
  const unlink = fs.unlink;
  const busy = Object.assign(new Error('fixture file locked'), { code: 'EBUSY' });
  const rmMock = t.mock.method(fs, 'rm', async (file, options) => {
    if (file !== retired) return rm(file, options);
    await unlink(path.join(retired, 'package.json')); // Simulate a partially deleted tree.
    throw busy;
  });
  const unlinkMock = t.mock.method(fs, 'unlink', async file => {
    if (file === files.archive) throw busy;
    return unlink(file);
  });
  try {
    await runtime.init();
    assert.equal(await exists(obsolete), false);
    assert.equal(await exists(retired), true);
    assert.ok(await exists(files.archive));
    assert.ok(await exists(files.meta));
  } finally {
    rmMock.mock.restore();
    unlinkMock.mock.restore();
  }

  await runtime.init();
  assert.equal(await exists(retired), false);
  assert.equal(await exists(files.archive), false);
  assert.equal(await exists(files.meta), false);
});

test('a same-version restore protects the selected snapshot and caps the automatic set', async t => {
  const { runtime, backups, agentFile } = await fixture(t);
  await runtime.init();
  await fs.writeFile(agentFile, 'requested');
  const target = await snapshot(backups, 1);
  await fs.writeFile(agentFile, 'current');
  const newer = await snapshot(backups, 2);
  const newest = await snapshot(backups, 3);

  await runtime.restore(target.id);

  assert.equal(await fs.readFile(agentFile, 'utf8'), 'requested');
  const items = await backups.list();
  assert.equal(items.length, 2);
  assert.equal(items[0].label, '还原前自动备份');
  assert.equal(items[0].automatic, true);
  assert.equal(items[1].id, target.id);
  for (const item of [newer, newest]) assert.equal(await exists(backups.item(item.id).archive), false);
  assert.equal(await exists(runtime.journalFile), false);
  await backups.restore(items[0].id);
  assert.equal(await fs.readFile(agentFile, 'utf8'), 'current');
});

test('startup recovers an interrupted same-version restore before pruning', async t => {
  const { runtime, backups, active, agentFile } = await fixture(t);
  const safety = await snapshot(backups, 1);
  await fs.writeFile(agentFile, 'restored variant');
  const target = await snapshot(backups, 2);
  await snapshot(backups, 3);
  await snapshot(backups, 4);
  await writeJson(runtime.journalFile, { previous: active, candidate: active, backupId: safety.id, restoreId: target.id });

  await runtime.init();

  assert.equal(await fs.readFile(agentFile, 'utf8'), 'current');
  assert.deepEqual(await snapshotIds(backups), [safety.id, target.id].sort());
  assert.deepEqual(runtime.active, active);
  assert.equal(await exists(runtime.journalFile), false);
});

function mockInstall(runtime) {
  runtime.ensureNode = runtime.ensureGit = async () => {};
  runtime.network.json = async url => ({ name: '@agegr/pi-web', version: url.split('/').at(-1), dist: { integrity: 'fixture' } });
  runtime.prepareCandidate = writeSlot;
  runtime.localApi = async () => ({ runningSessionIds: [] });
  runtime.startInternal = async () => { runtime.status = 'running'; };
}

test('successful repairs and version restores rotate old slots and cap automatic snapshots', async t => {
  const { runtime, backups, active, agentFile } = await fixture(t);
  await runtime.init();
  mockInstall(runtime);
  const restoreVersion = '0.18.0';
  await fs.writeFile(agentFile, 'for another version');
  const target = await snapshot(backups, 1, { slotVersion: restoreVersion });
  await fs.writeFile(agentFile, 'current');
  await snapshot(backups, 2);
  await snapshot(backups, 3);

  await runtime.install();
  const repaired = runtime.active;
  assert.notEqual(repaired.slot, active.slot);
  assert.equal(repaired.version, version);
  assert.equal(await exists(runtime.slotDirectory(active.slot)), false);
  assert.equal((await backups.list()).filter(item => item.automatic).length, 2);

  // Create an older target than the usual rotation would keep.
  const olderTarget = await snapshot(backups, 1, { slotVersion: restoreVersion });
  assert.equal(await exists(backups.item(target.id).archive), false);
  await runtime.restore(olderTarget.id);

  assert.deepEqual(await fs.readdir(runtime.runtimes), [runtime.active.slot]);
  assert.equal(runtime.active.version, restoreVersion);
  assert.equal(runtime.status, 'running');
  const retained = await backups.list();
  assert.equal(retained.length, 2);
  assert.ok(retained.some(item => item.id === olderTarget.id));
  assert.ok(retained.some(item => item.id !== olderTarget.id && item.automatic && item.version === version));
  assert.equal(await exists(runtime.journalFile), false);
});

test('failed activation rolls back the active slot and data before deleting anything', async t => {
  const { runtime, backups, active, agentFile } = await fixture(t);
  await runtime.init();
  mockInstall(runtime);
  const target = await snapshot(backups, 1, { slotVersion: '0.18.0' });
  const other = await snapshot(backups, 2);
  await fs.writeFile(agentFile, 'before upgrade');
  runtime.startInternal = async () => {
    assert.equal(await exists(runtime.slotDirectory(active.slot)), true);
    assert.equal((await backups.list()).length, 3);
    assert.equal(await exists(runtime.journalFile), true);
    await fs.writeFile(agentFile, 'candidate changed data');
    throw new Error('fixture activation failure');
  };

  await assert.rejects(runtime.restore(target.id), /fixture activation failure/);

  assert.equal(await fs.readFile(agentFile, 'utf8'), 'before upgrade');
  assert.deepEqual(runtime.active, active);
  assert.deepEqual(await fs.readdir(runtime.runtimes), [active.slot]);
  assert.equal(await exists(runtime.journalFile), false);
  assert.equal(await exists(backups.item(other.id).archive), false);
  const items = await backups.list();
  assert.equal(items.length, 2);
  assert.ok(items.some(item => item.id === target.id));
});
