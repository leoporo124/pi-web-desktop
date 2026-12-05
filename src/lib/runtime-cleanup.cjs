'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const semver = require('semver');
const { lstat, readJson, UUID_V4 } = require('./files.cjs');

const STALE = 24 * 60 * 60 * 1000;
const RETIRED = 'retired-';

async function plainTree(directory) {
  if (!(await lstat(directory))?.isDirectory()) return false;
  const pending = [directory];
  while (pending.length) {
    const parent = pending.pop();
    for (const entry of await fs.readdir(parent, { withFileTypes: true })) {
      if (entry.isDirectory()) pending.push(path.join(parent, entry.name));
      else if (!entry.isFile()) return false; // Includes symlinks and Windows junctions.
    }
  }
  return true;
}

async function attempt(logger, task) {
  try { await task(); }
  catch (error) { if (error.code !== 'ENOENT') logger.log(`旧运行环境文件暂未清理：${error.message}`); }
}

async function retireSlot(runtimes, slot) {
  const directory = path.join(runtimes, slot);
  if (!await plainTree(directory)) return;
  // Keep the identity after a partial deletion so the next launch can retry.
  const retired = path.join(runtimes, RETIRED + slot);
  if (await lstat(retired)) return;
  await fs.rename(directory, retired);
  await fs.rm(retired, { recursive: true, force: true });
}

async function appRuntime(directory, cutoff) {
  const names = await fs.readdir(directory);
  if (names.some(name => !['package.json', 'package-lock.json', 'node_modules'].includes(name))) return false;
  const file = path.join(directory, 'package.json');
  const stat = await lstat(file);
  if (!stat?.isFile() || stat.mtimeMs >= cutoff || stat.size > 4096) return false;
  const pkg = await readJson(file, null);
  return pkg?.private === true && Object.keys(pkg).length === 2 && pkg.dependencies &&
    Object.keys(pkg.dependencies).length === 1 && semver.valid(pkg.dependencies['@agegr/pi-web']);
}

async function toolStage(directory, name, cutoff) {
  const match = /^(node|git)-stage-(.+)$/.exec(name);
  if (!match || !UUID_V4.test(match[2])) return false;
  for (const entry of await fs.readdir(directory)) {
    const stat = await lstat(path.join(directory, entry));
    if (!stat || stat.mtimeMs >= cutoff) return false;
    const known = match[1] === 'node'
      ? (stat.isFile() && /^node\.zip(?:\.part)?$/.test(entry)) || (stat.isDirectory() && /^node-v\d+\.\d+\.\d+-win-x64$/.test(entry))
      : (stat.isFile() && /^git\.exe(?:\.part)?$/.test(entry)) || (stat.isDirectory() && entry === 'payload');
    if (!known) return false;
  }
  return true;
}

async function cleanupRuntimeFiles(root, activeSlot, logger, { startup, obsoleteSlot }) {
  const runtimes = path.join(root, 'runtimes');
  if (obsoleteSlot && obsoleteSlot !== activeSlot && UUID_V4.test(obsoleteSlot)) {
    await attempt(logger, async () => {
      if ((await lstat(runtimes))?.isDirectory()) await retireSlot(runtimes, obsoleteSlot);
    });
  }
  if (!startup) return;
  const cutoff = Date.now() - STALE;
  // Without a validated active slot there is no basis for discarding unnamed runtimes.
  if (activeSlot) await attempt(logger, async () => {
    if (!(await lstat(runtimes))?.isDirectory()) return;
    for (const name of await fs.readdir(runtimes)) {
      if (name === activeSlot || name === RETIRED + activeSlot) continue;
      const retired = name.startsWith(RETIRED) && UUID_V4.test(name.slice(RETIRED.length));
      if (!retired && !UUID_V4.test(name)) continue;
      const directory = path.join(runtimes, name);
      await attempt(logger, async () => {
        const stat = await lstat(directory);
        if (!stat?.isDirectory()) return;
        if (retired) {
          if (await plainTree(directory)) await fs.rm(directory, { recursive: true, force: true });
        } else if (stat.mtimeMs < cutoff && await appRuntime(directory, cutoff)) {
          const installLock = await lstat(path.join(directory, 'package-lock.json'));
          const modules = await lstat(path.join(directory, 'node_modules'));
          if ((!installLock || installLock.isFile() && installLock.mtimeMs < cutoff) &&
              (!modules || modules.isDirectory() && modules.mtimeMs < cutoff)) await retireSlot(runtimes, name);
        }
      });
    }
  });
  const tools = path.join(root, 'tools');
  await attempt(logger, async () => {
    if (!(await lstat(tools))?.isDirectory()) return;
    for (const name of await fs.readdir(tools)) {
      if (!/^(node|git)-stage-/.test(name)) continue;
      const directory = path.join(tools, name);
      await attempt(logger, async () => {
        const stat = await lstat(directory);
        if (stat?.isDirectory() && stat.mtimeMs < cutoff && await toolStage(directory, name, cutoff) && await plainTree(directory)) {
          await fs.rm(directory, { recursive: true, force: true });
        }
      });
    }
  });
}

module.exports = { cleanupRuntimeFiles };
