'use strict';

// A real packaged EXE with its own PE ProductName, AUMID and CLSID. Merely
// changing BrowserWindow.appId does not isolate Electron's toast registration.
const path = require('node:path');
const { build, Platform, Arch } = require('electron-builder');
const root = path.join(__dirname, '..');
const output = process.env.PI_TEST_APP_OUTPUT || path.join(require('node:os').tmpdir(), 'pi-web-test-build');
build({ projectDir: root, targets: Platform.WINDOWS.createTarget(process.env.PI_TEST_INSTALLER === '1' ? 'nsis' : 'dir', Arch.x64), config: {
  productName: 'Pi Web Test', appId: 'local.piweb.desktop.test',
  directories: { output }, extraMetadata: { piWebTestBuild: true },
  nsis: { shortcutName: 'Pi Web Test', createDesktopShortcut: false },
  afterAllArtifactBuild: null,
} }).catch(error => { console.error(error); process.exitCode = 1; });
