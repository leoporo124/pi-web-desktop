'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const asar = require('@electron/asar');
const yaml = require('js-yaml');
const root = path.join(__dirname, '..');
const archive = path.join(root, 'dist', 'win-unpacked', 'resources', 'app.asar');

try {
  let count = 0;
  function check(directory) {
    for (const item of fs.readdirSync(path.join(root, directory), { withFileTypes: true })) {
      const file = path.join(directory, item.name);
      if (item.isDirectory()) check(file);
      else {
        // asar's filesystem lookup uses native path separators on Windows.
        assert.deepEqual(asar.extractFile(archive, file), fs.readFileSync(path.join(root, file)), file);
        ++count;
      }
    }
  }
  for (const directory of ['src', 'assets', 'frontend/dist']) check(directory);
  const source = require('../package.json');
  const locales = fs.readdirSync(path.join(root, 'dist', 'win-unpacked', 'locales')).sort();
  assert.deepEqual(locales, source.build.electronLanguages.map(language => `${language}.pak`).sort(), 'Unexpected Chromium language packs');
  const packed = JSON.parse(asar.extractFile(archive, 'package.json').toString());
  // electron-builder intentionally strips scripts, build and devDependencies.
  for (const key of ['name', 'productName', 'version', 'main', 'dependencies']) assert.deepEqual(packed[key], source[key], key);
  assert.equal(packed.piWebTestBuild,undefined,'Production package must not contain test identity');
  const files = asar.listPackage(archive).map(file => file.replaceAll('\\', '/'));
  assert.ok(!files.some(file => file.includes('.smoke-data') || file.includes('frontend/node_modules')));
  assert.ok(!files.some(file => /(^|\/)(_cacache|_npx|runtimes)(\/|$)/.test(file)), 'Download caches and runtime slots must never be packaged');
  const metadata = fs.readFileSync(path.join(root, 'dist', 'latest.yml'), 'utf8');
  // electron-builder may rewrite the local manifest using plain YAML scalars.
  const installer = yaml.load(metadata).path;
  const buffer = fs.readFileSync(path.join(root, 'dist', installer));
  assert.ok(fs.statSync(path.join(root,'dist',installer+'.blockmap')).size>0,'Installer blockmap missing');
  const sha512 = createHash('sha512').update(buffer).digest('base64');
  const sha256 = createHash('sha256').update(buffer).digest('hex');
  assert.ok(metadata.includes(`version: ${source.version}\n`));
  assert.ok(metadata.includes(`sha512: ${sha512}`));
  assert.ok(metadata.includes(`size: ${buffer.length}`));
  assert.ok(fs.readFileSync(path.join(root, 'dist', 'SHA256SUMS.txt'), 'utf8').includes(sha256));
  const githubMetadata = fs.readFileSync(path.join(root, 'dist', 'github-latest.yml'), 'utf8');
  const { REPOSITORY } = require('../src/lib/release-source.cjs');
  const releaseUrl = `https://github.com/${REPOSITORY}/releases/download/v${source.version}/${encodeURIComponent(installer)}`;
  assert.equal(JSON.parse(/^path: (.+)$/m.exec(githubMetadata)[1]), releaseUrl);
  assert.ok(githubMetadata.includes(`  - url: ${JSON.stringify(releaseUrl)}`));
  for (const expected of [`version: ${source.version}\n`, `sha512: ${sha512}`, `size: ${buffer.length}`]) assert.ok(githubMetadata.includes(expected));
  console.log(JSON.stringify({ ok: true, asarFilesMatched: count, installer, bytes: buffer.length, sha256, sha512, metadataMatches: true }, null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
