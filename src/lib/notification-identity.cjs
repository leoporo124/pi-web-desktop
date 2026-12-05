'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

const APP_ID = 'local.piweb.desktop';
const TEST_APP_ID = `${APP_ID}.test`;
const TOAST_CLSID = 'E43F935D-76F8-491C-BFB3-D651CB561510';
const TEST_TOAST_CLSID = '548F8C34-C147-40C3-BE93-592B8D4D427E';

async function prepareNotificationIdentity({ app, shell, executable, testBuild, logger }) {
  // Electron derives the toast shortcut name from the EXE ProductName, not
  // app.setName(). Bare development Electron cannot cold-launch this app.
  // Native toasts are therefore tested with a separately named packaged EXE.
  if (!app.isPackaged) return;
  const programs = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs');
  await fs.mkdir(programs, { recursive: true });
  if (!testBuild) {
    const legacy = path.join(programs, 'Electron.lnk');
    try {
      await fs.access(legacy);
      const link = shell.readShortcutLink(legacy);
      const project = path.resolve(path.dirname(link.target), '..', '..', '..');
      if (link.appUserModelId === APP_ID && !link.args && /[\\/]node_modules[\\/]electron[\\/]dist[\\/]electron\.exe$/i.test(link.target)
        && JSON.parse(await fs.readFile(path.join(project, 'package.json'), 'utf8')).name === 'pi-web-desktop') {
        // Only our old, provably misregistered development shortcut. Never
        // remove another Electron application's shortcuts, CLSIDs or pins.
        await fs.unlink(legacy);
        logger.log('已移除旧开发测试遗留的 Electron 通知入口');
      }
    } catch (error) { if (error.code !== 'ENOENT') logger.log(`旧通知入口检查：${error.message}`); }
  }
  const name = testBuild ? 'Pi Web Test' : 'Pi Web';
  const shortcut = path.join(programs, `${name}.lnk`);
  if (!shell.writeShortcutLink(shortcut, 'create', {
    target: executable, args: '', cwd: path.dirname(executable),
    description: name, icon: executable, iconIndex: 0,
    appUserModelId: testBuild ? TEST_APP_ID : APP_ID,
    toastActivatorClsid: testBuild ? TEST_TOAST_CLSID : TOAST_CLSID,
  })) throw new Error('无法准备 Windows 通知启动入口');
}

async function enableNativeNotifications(options, activate) {
  if (!options.app.isPackaged) return false;
  try {
    await prepareNotificationIdentity(options);
    return activate();
  } catch (error) {
    options.logger.log(`系统通知暂不可用：${error.message}`);
    return false;
  }
}

module.exports = { APP_ID, TEST_APP_ID, prepareNotificationIdentity, enableNativeNotifications };
