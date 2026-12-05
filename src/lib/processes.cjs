'use strict';

const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const exec = promisify(execFile);

function delay(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

async function killTree(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === 'win32') {
    await exec('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }).catch(error => {
      if (child.exitCode === null && child.signalCode === null) throw error;
    });
  } else child.kill('SIGKILL');
}

async function run(program, args, { cwd, env, logger, signal, timeout = 20 * 60_000 } = {}) {
  signal?.throwIfAborted();
  const child = spawn(program, args, { cwd, env, windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
  let tail = '';
  const output = chunk => {
    const text = chunk.toString('utf8');
    tail = (tail + text).slice(-5000);
    logger?.log(text);
  };
  child.stdout.on('data', output);
  child.stderr.on('data', output);
  let stopped = false;
  const abort = () => { stopped = true; void killTree(child).catch(() => {}); };
  const timer = setTimeout(abort, timeout);
  signal?.addEventListener('abort', abort, { once: true });
  try {
    await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', code => {
        if (stopped) reject(new Error('操作已取消或超时'));
        else if (code === 0) resolve();
        else reject(new Error(`进程退出 (${code})：${tail.slice(-1800)}`));
      });
    });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
  return tail;
}

function cleanEnvironment(extra = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(electron_|node_options$|node_path$|npm_config_(target|runtime|disturl|arch|target_arch|build_from_source)$)/i.test(key)) delete env[key];
  }
  return Object.assign(env, extra);
}

module.exports = { run, killTree, delay, cleanEnvironment, exec };
