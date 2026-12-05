'use strict';

// Executed by the private Node.js distribution, never by Electron's Node ABI.
const path = require('node:path');
const { spawn } = require('node:child_process');
const pkg = process.env.PI_DESKTOP_PACKAGE;
const next = require.resolve('next/dist/bin/next', { paths: [pkg] });
const { rotatePreviewSecrets } = require(path.join(pkg, 'bin', 'rotate-preview-secrets.js'));
const rotation = rotatePreviewSecrets(path.join(pkg, '.next'));
if (!rotation.ok) throw new Error('Cannot rotate Pi Web preview secrets: ' + rotation.reason);
process.chdir(pkg);

let closing = false;
function shutdown() {
  if (closing) return;
  closing = true;
  // Emitting the event, rather than Process.kill(SIGTERM), allows graceful
  // Next.js and Pi session shutdown on Windows as well.
  process.emit('SIGTERM');
  const timer = setTimeout(() => {
    if (process.platform === 'win32') {
      spawn('taskkill.exe', ['/PID', String(process.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).unref();
    } else process.exit(0);
  }, 15_000);
  timer.unref();
}
process.on('message', message => { if (message?.type === 'shutdown') shutdown(); });
process.on('disconnect', shutdown);
// Report this server's real resident memory, not V8 heap size. No extra process,
// OS command, endpoint or change to the installed Pi Web package is needed.
const reportMemory = () => {
  if (process.connected && !closing) process.send({ type: 'memory', rss: process.memoryUsage.rss() }, () => {});
};
reportMemory();
setInterval(reportMemory, 3000).unref();
process.argv = [process.execPath, next, 'start', '-H', '127.0.0.1', '-p', process.env.PI_DESKTOP_PORT];
require(next);
