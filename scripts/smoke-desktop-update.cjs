'use strict';

// Serve a test-only, same-version installer as a simulated newer feed. Verifies
// the real packaged updater's HTTPS transport, SHA-512 check and download event;
// intentionally does not install a mislabeled version or disable TLS globally.
const { _electron } = require('playwright');
const https = require('node:https');
const fs = require('node:fs/promises');
const { createReadStream } = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const semver = require('semver');

async function main() {
  const root = path.join(__dirname, '..');
  const artifacts = path.join(require('node:os').tmpdir(), 'pi-web-update-smoke');
  await fs.mkdir(artifacts, { recursive: true });
  const key = path.join(artifacts, 'key.pem');
  const cert = path.join(artifacts, 'cert.pem');
  execFileSync('C:/Program Files/Git/usr/bin/openssl.exe', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1'], { stdio: 'ignore' });
  const certificateData = (await fs.readFile(cert, 'utf8')).replace(/\s/g, '');
  const dist = path.join(root, 'dist');
  const originalMetadata = await fs.readFile(path.join(dist, 'latest.yml'), 'utf8');
  const installerName = JSON.parse(/^path: (.+)$/m.exec(originalMetadata)[1]);
  const nextVersion = semver.inc(/^version: (.+)$/m.exec(originalMetadata)[1], 'patch');
  const metadata = originalMetadata.replace(/^version: .+$/m, 'version: ' + nextVersion);
  let requests = 0;
  const server = https.createServer({ key: await fs.readFile(key), cert: await fs.readFile(cert) }, (request, response) => {
    const url = new URL(request.url, 'https://localhost');
    if (url.pathname === '/latest.yml') { response.writeHead(200, { 'content-type': 'text/yaml' }); response.end(metadata); return; }
    if (url.pathname === '/' + installerName) {
      requests++;
      response.writeHead(200, { 'content-type': 'application/octet-stream' });
      createReadStream(path.join(dist, installerName)).pipe(response);
      return;
    }
    response.writeHead(404); response.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const feed = `https://127.0.0.1:${server.address().port}`;
  const profile = path.join(artifacts, 'profile');
  await fs.mkdir(path.join(profile, 'data'), { recursive: true });
  await fs.writeFile(path.join(profile, 'data', 'settings.json'), JSON.stringify({ registry: 'https://registry.npmjs.org', proxy: '', updateFeed: feed, closeToTray: false }));
  let application;
  try {
    application = await _electron.launch({ executablePath: process.env.PI_UI_EXE || path.join(dist, 'win-unpacked', 'Pi Web.exe'), args: [], env: { ...process.env, PI_WEB_DESKTOP_TEST_DATA: profile, LOCALAPPDATA: path.join(artifacts, 'cache-' + Date.now()) }, timeout: 40_000 });
    await application.evaluate(({ session }, { certificateData }) => {
      for (const target of [session.defaultSession, session.fromPartition('electron-updater', { cache: false })]) {
        target.setCertificateVerifyProc(({ hostname, certificate }, callback) => {
          callback(hostname === '127.0.0.1' && certificate.data.replace(/\s/g, '') === certificateData ? 0 : -3);
        });
      }
    }, { certificateData });
    const page = await application.firstWindow();
    await page.getByRole('heading', { name: '概览', exact: true }).waitFor();
    const check = await page.evaluate(() => window.piDesktop.invoke('check-desktop-update'));
    assert.equal(check.status, 'available');
    assert.equal(check.version, nextVersion);
    await page.evaluate(() => window.piDesktop.invoke('download-desktop-update'));
    const state = await page.evaluate(() => window.piDesktop.invoke('state'));
    assert.equal(state.updates.status, 'downloaded');
    assert.ok(requests > 0, 'Installer must actually be fetched from test server');
    await fs.writeFile(path.join(artifacts, 'result.json'), JSON.stringify({ ok: true, installer: installerName, check, downloadStatus: state.updates.status, requests }, null, 2));
    console.log('DESKTOP UPDATE SMOKE PASSED: packaged HTTPS feed check, actual installer download and SHA-512 validation. Installation was not triggered.');
  } finally {
    if (application) { await application.evaluate(({ app }) => app.quit()).catch(() => {}); await application.close().catch(() => {}); }
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
