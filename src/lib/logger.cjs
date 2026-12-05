'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');

function redact(text) {
  return String(text)
    .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi, '$1[已隐藏]@')
    .replace(/((?:authorization|api[_-]?key|access[_-]?token|password)\s*[:=]\s*)(?:Bearer\s+)?[^\s,;]+/gi, '$1[已隐藏]')
    .replace(/\bsk-[a-zA-Z0-9_-]{12,}\b/g, '[已隐藏密钥]');
}

class Logger extends EventEmitter {
  constructor(directory) {
    super();
    fs.mkdirSync(directory, { recursive: true });
    this.file = path.join(directory, 'desktop.log');
    this.lines = [];
    try {
      this.rotate();
      this.lines = fs.readFileSync(this.file, 'utf8').trim().split('\n').filter(Boolean).slice(-400);
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  rotate() {
    if (fs.existsSync(this.file) && fs.statSync(this.file).size > 4 * 1024 * 1024) {
      fs.renameSync(this.file, this.file + '.1');
    }
  }
  log(text) {
    for (const item of redact(text).replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/).filter(Boolean)) {
      const line = `${new Date().toLocaleString('sv-SE')}  ${item.slice(0, 6000)}`;
      this.lines.push(line);
      if (this.lines.length > 400) this.lines.shift();
      try { this.rotate(); fs.appendFileSync(this.file, line + '\n', { mode: 0o600 }); } catch { /* Keep in-memory diagnostics usable on a full disk. */ }
      this.emit('line', line);
    }
  }
  snapshot() { return this.lines.join('\n'); }
}

module.exports = { Logger, redact };
