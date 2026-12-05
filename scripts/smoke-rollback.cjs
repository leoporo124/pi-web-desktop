'use strict';

const path = require('node:path');
const fs = require('node:fs/promises');
const assert = require('node:assert/strict');
const { Settings } = require('../src/lib/settings.cjs');
const { Logger } = require('../src/lib/logger.cjs');
const { Network } = require('../src/lib/network.cjs');
const { Backups } = require('../src/lib/backups.cjs');
const { Runtime } = require('../src/lib/runtime.cjs');

async function main() {
  const root = path.join(__dirname, '..', '.smoke-data', 'data');
  const logger = new Logger(path.join(root, 'logs'));
  logger.on('line', line => console.log(line));
  const settings = new Settings(path.join(root, 'settings.json'));
  await settings.load();
  const network = new Network(settings, logger);
  const backups = new Backups(root, logger);
  const runtime = new Runtime({ root, settings, network, backups, logger });
  try {
    await runtime.init();
    assert.ok(runtime.active, 'Deploy smoke runtime first');
    const previous = { ...runtime.active };
    const marker = path.join(root, 'agent', 'rollback-smoke.txt');
    await fs.writeFile(marker, 'before-upgrade');
    const wasRunning = process.env.PI_ROLLBACK_STOPPED !== '1';
    if (wasRunning) await runtime.start();
    const start = runtime.startInternal.bind(runtime);
    let injected = false;
    runtime.startInternal = async () => {
      if (runtime.active.slot !== previous.slot && !injected) {
        injected = true;
        await fs.writeFile(marker, 'failed-migration');
        throw new Error('Injected candidate health-check failure');
      }
      return start();
    };
    await assert.rejects(runtime.install(previous.version), /Injected candidate/);
    assert.ok(injected);
    assert.deepEqual(runtime.active, previous);
    assert.equal(await fs.readFile(marker, 'utf8'), 'before-upgrade');
    assert.equal(runtime.status, wasRunning ? 'running' : 'stopped');
    if (wasRunning) assert.ok(Array.isArray((await runtime.localApi('/api/agent/running')).runningSessionIds));
    else assert.equal(runtime.child, null);
    await fs.rm(marker);
    console.log('ROLLBACK SMOKE PASSED: real candidate install, failed activation, data restoration and original ' + (wasRunning ? 'running' : 'stopped') + ' state preserved.');
  } finally { await runtime.shutdown(); await network.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
