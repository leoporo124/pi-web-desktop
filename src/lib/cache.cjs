'use strict';

const fs = require('node:fs/promises');
const { createReadStream } = require('node:fs');
const { createHash } = require('node:crypto');
const path = require('node:path');
const semver = require('semver');

function samePath(left, right) {
  if (!left) return false;
  const normalize = value => {
    const resolved = path.resolve(value);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  };
  return normalize(left) === normalize(right);
}

function npmCacheEnvironment(env, root) {
  const result = { ...env };
  const legacy = path.join(root, 'cache', 'npm');
  // Old workspaces can launch a new desktop with the obsolete override still
  // inherited. Drop only our old path; retain the user's own npm configuration.
  for (const key of Object.keys(result)) {
    if (/^npm_config_cache$/i.test(key) && samePath(result[key], legacy)) delete result[key];
  }
  return result;
}

async function directoryExists(directory) {
  try {
    const stat = await fs.lstat(directory);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('缓存目录不是普通目录，已停止清理');
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

async function fileHash(file) {
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('更新缓存不是普通文件');
  const hash = createHash('sha512');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('base64');
}

async function cleanupInstalledUpdate(cache, version, logger) {
  // Run once at packaged startup, before any update check/download is possible.
  // Only a versioned, checksum-verified installer that is already installed is
  // eligible. Unknown files and newer pending updates must remain untouched.
  if (!semver.valid(version)) return;
  try {
    if (!await directoryExists(cache)) return;
    const pending = path.join(cache, 'pending');
    if (!await directoryExists(pending)) return;
    const metaFile = path.join(pending, 'update-info.json');
    const stat = await fs.lstat(metaFile);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 64 * 1024) return;
    const meta = JSON.parse(await fs.readFile(metaFile, 'utf8'));
    const match = /^Pi-Web-(\d+\.\d+\.\d+)-windows-x64-setup\.exe$/.exec(meta.fileName);
    if (!match || !semver.valid(match[1]) || semver.gt(match[1], version) || typeof meta.sha512 !== 'string') return;
    const installer = path.join(pending, meta.fileName);
    if (await fileHash(installer) !== meta.sha512) return;
    const cachedInstaller = path.join(cache, 'installer.exe');
    try {
      if (await fileHash(cachedInstaller) === meta.sha512) await fs.unlink(cachedInstaller);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    await fs.unlink(installer);
    await fs.unlink(metaFile);
    logger?.log('已清理安装完成的软件更新缓存');
  } catch (error) {
    // Installers may still be running/locked. Defer instead of touching their
    // process or making an otherwise healthy desktop fail to start.
    if (error.code !== 'ENOENT') logger?.log(`更新缓存暂未清理：${error.message}`);
  }
}

module.exports = { npmCacheEnvironment, cleanupInstalledUpdate };
