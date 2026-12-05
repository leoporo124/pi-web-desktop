'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { createReadStream } = require('node:fs');
const { REPOSITORY } = require('../src/lib/release-source.cjs');

async function digest(file, algorithm, encoding) {
  const hash = createHash(algorithm);
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest(encoding);
}

module.exports = async context => {
  const installer = context.artifactPaths.find(file => file.endsWith('-setup.exe'));
  if (!installer) return [];
  const version = context.configuration?.extraMetadata?.version || require('../package.json').version;
  const file = path.basename(installer);
  const sha512 = await digest(installer, 'sha512', 'base64');
  const sha256 = await digest(installer, 'sha256', 'hex');
  const size = (await fs.stat(installer)).size;
  const releaseDate = JSON.stringify(new Date().toISOString());
  const contents = url => `version: ${version}\nfiles:\n  - url: ${JSON.stringify(url)}\n    sha512: ${sha512}\n    size: ${size}\npath: ${JSON.stringify(url)}\nsha512: ${sha512}\nreleaseDate: ${releaseDate}\n`;
  const metadata = path.join(path.dirname(installer), 'latest.yml');
  await fs.writeFile(metadata, contents(file));
  // Commit this manifest as updates/latest.yml after uploading the installer.
  const githubMetadata = path.join(path.dirname(installer), 'github-latest.yml');
  await fs.writeFile(githubMetadata, contents(`https://github.com/${REPOSITORY}/releases/download/v${version}/${encodeURIComponent(file)}`));
  const sums = path.join(path.dirname(installer), 'SHA256SUMS.txt');
  await fs.writeFile(sums, `${sha256}  ${file}\n`);
  return [metadata, githubMetadata, sums];
};
