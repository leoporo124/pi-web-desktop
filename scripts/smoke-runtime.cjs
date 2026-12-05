'use strict';

const path = require('node:path');
const fs = require('node:fs/promises');
const { Settings } = require('../src/lib/settings.cjs');
const { Logger } = require('../src/lib/logger.cjs');
const { Network } = require('../src/lib/network.cjs');
const { Backups } = require('../src/lib/backups.cjs');
const { Runtime, BASELINE } = require('../src/lib/runtime.cjs');

async function main() {
  const userData = path.resolve(process.env.PI_WEB_DESKTOP_TEST_DATA || path.join(__dirname, '..', '.smoke-data'));
  const root = path.join(userData, 'data');
  const logger = new Logger(path.join(root, 'logs'));
  logger.on('line', line => console.log(line));
  const settings = new Settings(path.join(root, 'settings.json'));
  await settings.load();
  const network = new Network(settings, logger);
  const backups = new Backups(root, logger);
  const runtime = new Runtime({ root, settings, network, logger, backups });
  let lastProgress = '';
  runtime.on('state', state => { if (state.progress && state.progress !== lastProgress) { console.log(state.progress); lastProgress = state.progress; } });
  try {
    await runtime.init();
    if (process.env.PI_SMOKE_REUSE === '1' && runtime.active) await runtime.start();
    else await runtime.install(runtime.active?.version || BASELINE);
    const running = await runtime.localApi('/api/agent/running');
    if (!Array.isArray(running.runningSessionIds)) throw new Error('Running API failed');
    // Pi Web requires a selected/authorized project before model discovery.
    // A package directory is deliberately not an allowed project on first run.
    const workspace = path.join(userData, 'workspace');
    await fs.mkdir(workspace, { recursive: true });
    const valid = await runtime.localApi('/api/cwd/validate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cwd: workspace }) });
    if (!valid.success) throw new Error('Workspace validation failed');
    const models = await runtime.localApi('/api/models?cwd=' + encodeURIComponent(workspace));
    if (!models || typeof models !== 'object') throw new Error('Models API failed');
    const update = await runtime.checkUpdate();
    if (!update.latest) throw new Error('Update check failed');
    const backup = await runtime.backup();
    await fs.writeFile(path.join(root, 'agent', 'smoke-marker.txt'), 'after-backup');
    await runtime.restore(backup.id);
    try { await fs.access(path.join(root, 'agent', 'smoke-marker.txt')); throw new Error('Restore did not replace agent data'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    const state = runtime.snapshot();
    await fs.writeFile(path.join(userData, 'smoke-result.json'), JSON.stringify({ ok: true, ...state, backupCount: (await backups.list()).length, testedAt: new Date().toISOString() }, null, 2));
    console.log(process.env.PI_SMOKE_REUSE === '1'
      ? 'SMOKE PASSED: existing runtime startup, workspace/models APIs, update check, backup and restore.'
      : 'SMOKE PASSED: install/repair, native terminal, startup, APIs, update check, backup and restore.');
  } finally { await runtime.shutdown(); await network.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
