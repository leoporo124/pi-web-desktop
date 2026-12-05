'use strict';

// Actual HTTPS feed/download/checksum regression without Electron or installers.
// All updater data/cache goes into a unique temporary directory. Installation,
// application shutdown and relaunch are deliberately unreachable.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { createReadStream } = require('node:fs');
const { createHash } = require('node:crypto');
const path = require('node:path');
const { NsisUpdater } = require('electron-updater');
const { NodeHttpExecutor } = require('builder-util/out/nodeHttpExecutor');
const { ElectronHttpExecutor } = require('electron-updater/out/electronHttpExecutor');
const { DesktopUpdates } = require('../src/lib/desktop-updates.cjs');
const { DEFAULT_UPDATE_FEED } = require('../src/lib/release-source.cjs');

async function main() {
  const parent = path.join(process.env.LOCALAPPDATA, 'Temp', 'opencode');
  const directory = await fs.mkdtemp(path.join(parent, 'pi-release-download-'));
  const requests = [];
  class HttpsExecutor extends NodeHttpExecutor {
    createRequest(options, callback) {
      assert.equal(options.protocol, 'https:', 'Only real, verified HTTPS is allowed');
      requests.push(`${options.protocol}//${options.hostname || options.host}${options.path}`);
      return super.createRequest(options, callback);
    }
    download(url, destination, options) {
      // Shares the upstream executor's download/hash pipeline, but uses Node's
      // HTTPS transport instead of starting Electron just to make requests.
      return ElectronHttpExecutor.prototype.download.call(this, url, destination, options);
    }
  }
  const forbidden = () => { throw new Error('Installation/application operations are forbidden in this check'); };
  const config = path.join(directory, 'app-update.yml');
  await fs.writeFile(config, 'updaterCacheDirName: isolated-release-download\n');
  const adapter = { version: '0.1.9', name: 'Pi Web Download Verification', isPackaged: true, appUpdateConfigPath: config, userDataPath: path.join(directory, 'data'), baseCachePath: path.join(directory, 'cache'), whenReady: async () => {}, quit: forbidden, relaunch: forbidden, onQuit: forbidden };
  let updater;
  const updates = new DesktopUpdates({
    settings: { value: { updateFeed: DEFAULT_UPDATE_FEED } }, app: { isPackaged: true },
    logger: { log: message => console.log(message) },
    createUpdater: options => {
      updater = new NsisUpdater(null, adapter);
      updater.httpExecutor = new HttpsExecutor();
      updater.setFeedURL(options);
      updater.quitAndInstall = forbidden;
      updater.doInstall = forbidden;
      return updater;
    }
  });
  const states = [];
  updates.on('state', state => states.push(state));
  await updates.check();
  const version = require('../package.json').version;
  assert.equal(updates.state.status, 'available');
  assert.equal(updates.state.version, version);
  await updates.download();
  assert.equal(updates.state.status, 'downloaded');
  assert.equal(updates.state.progress, 100);
  const file = updater.installerPath;
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  const sha256 = hash.digest('hex');
  const expected = (await fs.readFile(path.join(__dirname, '..', 'dist', 'SHA256SUMS.txt'), 'utf8')).split(/\s+/)[0];
  assert.equal(sha256, expected);
  assert.ok(requests.some(url => url.startsWith(DEFAULT_UPDATE_FEED + '/latest.yml')));
  assert.ok(requests.some(url => url.includes(`/releases/download/v${version}/`)));
  assert.ok(!requests.some(url => url.includes('.blockmap')));
  const result = { ok: true, version, installer: file, bytes: (await fs.stat(file)).size, sha256, upstreamSha512Verified: true, fullDownload: true, installed: false, electronStarted: false, states, requests };
  await fs.writeFile(path.join(directory, 'result.json'), JSON.stringify(result, null, 2));
  console.log(JSON.stringify({ ...result, states: states.map(state => ({ status: state.status, progress: state.progress })) }, null, 2));
}

main().catch(error => { console.error(error); process.exitCode = 1; });
