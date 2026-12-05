'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

module.exports = async context => {
  // The update URL comes from the built-in project feed or a saved custom feed.
  // electron-updater still reads the on-disk config to locate its cache.
  await fs.writeFile(path.join(context.appOutDir, 'resources', 'app-update.yml'), 'updaterCacheDirName: pi-web-desktop-updater\n', 'utf8');
};
