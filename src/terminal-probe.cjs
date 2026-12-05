'use strict';

// A short-lived `cmd /c echo` can exit before ConPTY finishes connecting its
// pipes. Use a live shell, attach listeners first, then send the probe.
const path = require('node:path');
const directory = process.argv[2];
const pty = require(require.resolve('node-pty', { paths: [directory] }));
const terminal = pty.spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/q'], {
  cwd: directory, env: process.env, cols: 80, rows: 24, name: 'xterm-256color',
});
let output = '';
let succeeded = false;
let ending = false;
function finish(code) {
  if (ending) return;
  ending = true;
  clearTimeout(timeout);
  try { terminal.kill(); } catch { /* Already exited. */ }
  // node-pty's Windows helper can retain a handle after its shell has exited.
  // This disposable process is not the application; all PTY children have
  // already been asked to close before releasing the probe process.
  setTimeout(() => process.exit(code), 300);
}
const timeout = setTimeout(() => {
  console.error('Terminal probe timed out. Output: ' + JSON.stringify(output.slice(-1000)));
  finish(2);
}, 15_000);
terminal.onData(data => {
  output += data;
  if (!succeeded && output.includes('pi-web-terminal-ok')) {
    succeeded = true;
    console.log('Native Windows terminal: OK');
    finish(0);
  }
});
terminal.onExit(event => {
  if (ending) return;
  if (!succeeded || event.exitCode) {
    console.error('Terminal exited without a successful probe: ' + JSON.stringify(output.slice(-1000)));
    finish(1);
  }
});
// The caret keeps the echoed input distinct from the command's actual output.
setTimeout(() => terminal.write('echo pi-web-terminal-^ok\r'), 500);
