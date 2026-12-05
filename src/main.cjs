'use strict';

const { app, BrowserWindow, WebContentsView, Tray, Menu, Notification, nativeImage, ipcMain, protocol, net, session, screen, dialog, shell, safeStorage } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { pathToFileURL } = require('node:url');
const { randomBytes, createHmac } = require('node:crypto');
const { Settings } = require('./lib/settings.cjs');
const { Logger } = require('./lib/logger.cjs');
const { Network } = require('./lib/network.cjs');
const { ProxyController, sessionProxyConfig } = require('./lib/proxy.cjs');
const { Runtime, BASELINE } = require('./lib/runtime.cjs');
const { Backups } = require('./lib/backups.cjs');
const { DesktopUpdates } = require('./lib/desktop-updates.cjs');
const { cleanupInstalledUpdate } = require('./lib/cache.cjs');
const { within } = require('./lib/files.cjs');
const { DesktopNotifications, isRuntimeUrl } = require('./lib/notifications.cjs');
const { pageTransition } = require('./lib/page-transition.cjs');
const { createPageNavigation } = require('./lib/page-navigation.cjs');
const { APP_ID: PRODUCTION_APP_ID, TEST_APP_ID, enableNativeNotifications } = require('./lib/notification-identity.cjs');

protocol.registerSchemesAsPrivileged([{ scheme: 'pi-app', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
const testBuild = require('../package.json').piWebTestBuild === true;
const packagedAppId = testBuild ? TEST_APP_ID : PRODUCTION_APP_ID;
const APP_ID = app.isPackaged ? packagedAppId : `${PRODUCTION_APP_ID}.development`;
app.setAppUserModelId(APP_ID);
if (process.env.PI_WEB_DESKTOP_TEST_DATA) app.setPath('userData', path.resolve(process.env.PI_WEB_DESKTOP_TEST_DATA));
else if (testBuild) app.setPath('userData', path.join(app.getPath('appData'), 'Pi Web Test'));

let window;
let view;
let tray;
let runtime;
let settings;
let logger;
let network;
let proxyController;
let backups;
let updates;
let notifications;
let page = 'manage';
let loadedPort;
let chatLoading;
let stateRevision = 0;
let manageTitle = '概览 · Pi Web';
let quitting = false;
let quitPending = false;
let quitClosing = false;
let trayAvailable = false;
let trayState;
let activationReady;
const whenActivationReady = new Promise(resolve => { activationReady = resolve; });
const iconPath = path.join(__dirname, '..', 'assets', 'icon.png');

if (app.requestSingleInstanceLock()) {
  app.on('second-instance', () => showWindow());
  app.whenReady().then(launch).catch(async error => {
    logger?.log(error.stack || error.message);
    dialog.showErrorBox('Pi Web 无法启动', `${error.message}\n\n现有数据不会被删除。`);
    quitting = true;
    await runtime?.shutdown().catch(() => {});
    app.quit();
  });
} else app.quit();

function showWindow() { if (!window || quitClosing) return; if (window.isMinimized()) window.restore(); window.show(); window.focus(); }
function sendState() {
  if (!window || window.isDestroyed() || window.webContents.isDestroyed()) return;
  syncWindowTitle();
  window.webContents.send('desktop:state', state());
  updateTray();
}
function state() {
  return { revision: ++stateRevision, appVersion: app.getVersion(), page, runtime: runtime.snapshot(), settings: settings.snapshot(), updates: updates.snapshot() };
}
function fitView() {
  if (!view || !window) return;
  const [width, height] = window.getContentSize();
  // Keep the original Vue sidebar visible; Pi Web occupies its content area.
  // Windows reports 0x0 while minimized. Runtime metrics also reach this path;
  // keep the last valid bounds instead of collapsing the workspace until the
  // next metrics tick. Visibility still follows page/runtime changes below.
  if (!window.isMinimized() && width > 240 && height > 0) {
    view.setBounds({ x: 240, y: 0, width: width - 240, height });
  }
  view.setVisible(page === 'chat' && runtime.status === 'running');
}
const pageSurface = key => key === 'chat'
  ? [view?.webContents, 'body > :not(script):not(style):not(link)']
  : [window?.webContents, '[data-manage-motion]'];
const navigation = createPageNavigation({
  current: () => page,
  normalize: next => next === 'chat' && runtime.status === 'running' && !runtime.busy ? 'chat' : 'manage',
  load: loadChat,
  animate: (key, phase) => pageTransition(...pageSurface(key), phase).catch(error => logger.log(`页面动效不可用：${error.message}`)),
  commit: commitPage,
});
function setPage(next) { return navigation.request(next); }
function commitPage(next) {
  page = next;
  fitView();
  // Hidden WebContentsViews may retain DOM focus. Move it explicitly so the
  // upstream's existing !document.hasFocus() notification check remains valid.
  if (window) {
    if (page === 'chat') view?.webContents.focus();
    else window.webContents.focus();
  }
  sendWorkspaceAttention();
  sendState();
}

function syncWindowTitle() {
  if (!window || window.isDestroyed()) return;
  const title = page === 'chat' ? '工作台 · Pi Web' : manageTitle;
  if (window.getTitle() !== title) window.setTitle(title);
}

function workspaceHasFocus() {
  return Boolean(window && !window.isDestroyed() && window.isVisible() && !window.isMinimized() && window.isFocused() && page === 'chat');
}
function sendWorkspaceAttention() {
  if (view && !view.webContents.isDestroyed()) view.webContents.send('workspace:notification-event', { type: 'attention', focused: workspaceHasFocus() });
}

async function applyProxy() {
  const config = sessionProxyConfig(settings.value.proxy);
  const sessions = [session.defaultSession, session.fromPartition('persist:pi-workspace'), session.fromPartition('electron-updater', { cache: false })];
  for (const target of sessions) {
    // Do not close active workspace connections: saving unrelated settings must
    // not terminate in-flight tasks. Chromium applies the new proxy config.
    await target.setProxy(config);
  }
}

async function loadChat() {
  if (quitClosing) return;
  if (!view) createChatView();
  if (loadedPort === runtime.port) return;
  if (chatLoading) return chatLoading;
  chatLoading = loadChatDocument();
  try { await chatLoading; } finally { chatLoading = null; }
}
async function loadChatDocument() {
  const url = `http://127.0.0.1:${runtime.port}`;
  // Use Pi Web's own signed cookie, without exposing a password to renderers.
  if (runtime.password) {
    const payload = `v1.${Math.floor(Date.now() / 1000) + 30 * 86400}.${randomBytes(16).toString('hex')}`;
    const signature = createHmac('sha256', runtime.password).update(`pi-web-session:${payload}`).digest('hex');
    await view.webContents.session.cookies.set({ url, name: 'pi_web_session', value: `${payload}.${signature}`, httpOnly: true, sameSite: 'strict', path: '/' });
  } else await view.webContents.session.cookies.remove(url, 'pi_web_session');
  await view.webContents.loadURL(url);
  loadedPort = runtime.port;
}

function safeExternal(value) {
  try {
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return false;
    void shell.openExternal(url.href).catch(error => logger.log(error.message));
    return true;
  } catch { return false; }
}

function createChatView() {
  const isolatedSession = session.fromPartition('persist:pi-workspace');
  isolatedSession.setPermissionRequestHandler((_contents, permission, callback, details) => {
    callback(_contents === view?.webContents && details.isMainFrame && isRuntimeUrl(details.requestingUrl, runtime.port) && ['clipboard-sanitized-write', 'notifications'].includes(permission));
  });
  isolatedSession.setPermissionCheckHandler((contents, permission, origin) => contents === view?.webContents && isRuntimeUrl(origin, runtime.port) && permission === 'notifications');
  view = new WebContentsView({ webPreferences: { preload: path.join(__dirname, 'workspace-preload.cjs'), nodeIntegration: false, contextIsolation: true, sandbox: true, backgroundThrottling: false, session: isolatedSession, webSecurity: true } });
  view.setBackgroundColor('#1a1a1a');
  window.contentView.addChildView(view);
  view.webContents.setWindowOpenHandler(({ url }) => { safeExternal(url); return { action: 'deny' }; });
  view.webContents.on('will-navigate', (event, url) => {
    if (new URL(url).origin !== `http://127.0.0.1:${runtime.port}`) { event.preventDefault(); safeExternal(url); }
  });
  view.webContents.on('render-process-gone', (_event, detail) => {
    notifications.clear();
    logger.log(`工作台页面退出：${detail.reason}`);
    loadedPort = null;
    void setPage('manage');
  });
  view.webContents.on('did-start-navigation', (_event, _url, inPlace, isMainFrame) => { if (isMainFrame && !inPlace) notifications.clear(); });
  view.webContents.on('did-finish-load', sendWorkspaceAttention);
  fitView();
}

async function launch() {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('此版本仅支持 Windows x64');
  const root = path.join(app.getPath('userData'), 'data');
  logger = new Logger(path.join(root, 'logs'));
  settings = new Settings(path.join(root, 'settings.json'), {
    encrypt: value => {
      if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows 密码保护暂不可用，访问密码未保存');
      return safeStorage.encryptString(value).toString('base64');
    },
    decrypt: value => safeStorage.decryptString(Buffer.from(value, 'base64')),
  });
  await settings.load();
  await applyProxy();
  const systemProxySession = session.fromPartition('pi-system-proxy', { cache: false });
  await systemProxySession.setProxy({ mode: 'system' });
  proxyController = new ProxyController({ settings, logger, resolveProxy: url => systemProxySession.resolveProxy(url) });
  network = new Network(settings, logger, { proxyController });
  backups = new Backups(root, logger);
  runtime = new Runtime({ root, settings, network, logger, backups, proxyController });
  let nativeNotificationsReady = false;
  notifications = new DesktopNotifications({ Notification, icon: iconPath, logger,
    getContext: () => ({ contents: view?.webContents, port: runtime.port, running: runtime.status === 'running', focused: workspaceHasFocus(), enabled: settings.value.notificationsEnabled && nativeNotificationsReady }),
    activate: async target => {
      showWindow();
      await whenActivationReady;
      showWindow();
      await setPage('chat');
      if (target && page === 'chat' && isRuntimeUrl(target, runtime.port) && view && view.webContents.getURL() !== target) await view.webContents.loadURL(target);
      view?.webContents.focus();
    },
  });
  // Register the COM activator at startup too, so an old toast can cold-start
  // the packaged app even before this run has created a Notification object.
  nativeNotificationsReady = await enableNativeNotifications({ app, shell, executable: process.execPath, testBuild, logger }, () => {
    Notification.handleActivation(details => notifications.handleActivation(details));
    return Notification.isSupported();
  });
  try { await runtime.init(); }
  catch (error) { runtime.update({ error: error.message }); logger.log(error.message); }
  updates = new DesktopUpdates({ settings, logger, app, installUpdate: requestQuit });
  if (app.isPackaged && !testBuild && !process.env.PI_WEB_DESKTOP_TEST_DATA) {
    const cacheBase = process.env.LOCALAPPDATA || path.join(app.getPath('home'), 'AppData', 'Local');
    await cleanupInstalledUpdate(path.join(cacheBase, 'pi-web-desktop-updater'), app.getVersion(), logger);
  }
  runtime.on('state', () => {
    const previousPage = page;
    if (runtime.busy && page === 'chat') page = 'manage';
    if (runtime.status !== 'running') { loadedPort = null; notifications.clear(); if (page === 'chat') page = 'manage'; }
    if (previousPage !== page || runtime.status !== 'running') {
      navigation.invalidate();
      for (const key of ['manage', 'chat']) void pageTransition(...pageSurface(key), 'reset').catch(() => {});
      sendWorkspaceAttention();
    }
    fitView();
    sendState();
  });
  updates.on('state', sendState);
  logger.on('line', line => { if (window && !window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send('desktop:log', line); });

  protocol.handle('pi-app', request => {
    const url = new URL(request.url);
    const allowed = /^\/(?:index\.html|icon\.png|assets\/[a-zA-Z0-9_-]+\.(?:js|css))$/;
    const directory = path.join(__dirname, '..', 'frontend', 'dist');
    const file = path.join(directory, url.pathname.slice(1));
    if (url.host !== 'ui' || !allowed.test(url.pathname) || !within(directory, file)) return new Response('Not found', { status: 404 });
    return net.fetch(pathToFileURL(file).href).catch(error => { logger.log(`界面资源读取失败 ${file}: ${error.stack || error.message}`); throw error; });
  });

  const workArea = screen.getPrimaryDisplay().workAreaSize;
  window = new BrowserWindow({
    title: 'Pi Web', width: Math.min(1440, workArea.width), height: Math.min(920, workArea.height), minWidth: 820, minHeight: 600, icon: iconPath,
    backgroundColor: '#1a1a1a', autoHideMenuBar: true, show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  });
  // Set the window property store BEFORE the taskbar button is created. A
  // BrowserWindow PNG/WM_SETICON alone does not define Explorer's group/relaunch
  // icon; Chromium can otherwise leave its Electron identity on that button.
  window.setAppDetails({ appId: APP_ID, appIconPath: app.isPackaged ? process.execPath : path.join(__dirname, '..', 'build', 'icon.ico'), appIconIndex: 0,
    relaunchCommand: app.isPackaged ? `"${process.execPath}"` : `"${process.execPath}" "${app.getAppPath()}"`,
    relaunchDisplayName: 'Pi Web' });
  Menu.setApplicationMenu(null);
  // Native window title is owned by the desktop shell, not whichever renderer
  // last emitted a title update (including the hidden management document).
  window.webContents.on('page-title-updated', (_event, title) => {
    if (['概览 · Pi Web', '快照管理 · Pi Web', '运行日志 · Pi Web', '应用设置 · Pi Web'].includes(title)) manageTitle = title;
    syncWindowTitle();
  });
  window.on('page-title-updated', event => { event.preventDefault(); syncWindowTitle(); });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => { if (url !== 'pi-app://ui/index.html') event.preventDefault(); });
  for (const event of ['resize', 'restore', 'show']) window.on(event, fitView);
  for (const event of ['focus', 'blur', 'show', 'hide', 'minimize', 'restore']) window.on(event, sendWorkspaceAttention);
  window.on('close', event => {
    if (quitting || app.piUpdating) return;
    event.preventDefault();
    if (settings.value.closeToTray && trayAvailable) window.hide();
    else void requestQuit();
  });
  window.on('closed', () => { notifications.clear(); view?.webContents.close(); view = null; window = null; });
  createTray();
  registerActions();
  await window.loadURL('pi-app://ui/index.html');
  window.show();
  try {
    if (runtime.active) {
      await runtime.start();
      await setPage('chat');
    }
  } catch (error) { runtime.update({ error: error.message }); logger.log(error.message); }
  activationReady();
  sendState();
  if (process.env.PI_WEB_DESKTOP_UI_SMOKE === '1') {
    setTimeout(async () => {
      try {
        const image = await window.webContents.capturePage();
        await fs.writeFile(path.join(app.getPath('userData'), 'ui-smoke.png'), image.toPNG());
        await fs.writeFile(path.join(app.getPath('userData'), 'ui-state.json'), JSON.stringify(state(), null, 2));
      } finally { quitting = true; await runtime.shutdown(); app.quit(); }
    }, 2000);
  }
}

function updateTray() {
  if (!tray || tray.isDestroyed()) return;
  if (quitPending) {
    const nextState = quitClosing ? 'quitting' : 'checking-quit';
    if (trayState === nextState) return;
    trayState = nextState;
    const label = quitClosing ? '正在退出…' : '正在检查任务…';
    tray.setToolTip(`Pi Web · ${label}`);
    tray.setContextMenu(Menu.buildFromTemplate([{ label, enabled: false }]));
    return;
  }
  const running = runtime?.status === 'running';
  const nextState = `${running}:${Boolean(runtime?.active)}:${runtime?.busy}`;
  if (trayState === nextState) return;
  trayState = nextState;
  tray.setToolTip(`Pi Web · ${running ? '运行中' : '已停止'}`);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '打开 Pi Web', click: showWindow },
    { label: '管理', click: () => { showWindow(); void setPage('manage'); } },
    { type: 'separator' },
    { label: running ? '停止服务' : '启动服务', enabled: Boolean(runtime?.active) && !runtime.busy, click: () => {
      void (running ? runtime.stop() : runtime.start().then(() => setPage('chat'))).catch(error => { showWindow(); dialog.showErrorBox('Pi Web', error.message); });
    } },
    { label: '退出', click: () => void requestQuit() },
  ]));
}

function createTray() {
  try {
    tray = new Tray(nativeImage.createFromPath(iconPath).resize({ width: 32, height: 32 }));
    tray.on('double-click', showWindow);
    trayAvailable = true;
    updateTray();
  } catch (error) { logger.log(`托盘不可用：${error.message}`); }
}

function registerActions() {
  ipcMain.handle('workspace:notify', (event, value) => notifications.show(event, value));
  ipcMain.handle('workspace:attention', event => notifications.trusted(event) && workspaceHasFocus());
  ipcMain.on('workspace:notification-close', (event, id) => { if (notifications.trusted(event) && typeof id === 'string') notifications.close(id); });
  ipcMain.handle('desktop:action', async (event, action, value) => {
    if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame || event.senderFrame.origin !== 'pi-app://ui') {
      throw new Error('请求来源无效');
    }
    try {
      if (quitClosing) throw new Error('正在退出，请稍候');
      switch (action) {
        case 'state': {
          const items = await backups.list();
          return { ...state(), logs: logger.snapshot(), backups: items };
        }
        case 'page': await setPage(value); return state();
        case 'install': await runtime.install(value || runtime.active?.version || BASELINE); await setPage('chat'); break;
        case 'start': await runtime.start(); await setPage('chat'); break;
        case 'stop': await runtime.stop(); break;
        case 'restart': await runtime.restart(); await setPage('chat'); break;
        case 'check-runtime-update': return await runtime.checkUpdate();
        case 'runtime-versions': return await runtime.versions();
        // Only the trusted settings form reads the password, never the workspace
        // or the regular desktop:state broadcast. No credentials in browser URLs.
        case 'get-settings': return { ...settings.value };
        case 'save-settings': {
          if (runtime.busy) throw new Error('维护期间不能保存设置');
          const { validateSettings } = require('./lib/settings.cjs');
          const next = validateSettings({ ...settings.value, ...value });
          if (updates.state.status === 'downloading') throw new Error('正在下载软件更新，请稍后保存');
          const oldFeed = settings.value.updateFeed;
          await runtime.configure(next, applyProxy);
          if (!next.notificationsEnabled) notifications.clear();
          if (oldFeed !== next.updateFeed) updates.reset();
          sendState();
          break;
        }
        case 'backup': await runtime.backup(value?.name); break;
        // Confirmation dialogs are the original Vue dialogs, not a second native prompt.
        case 'restore': await runtime.restore(value); break;
        case 'remove-backup': {
          if (runtime.busy) throw new Error('维护期间不能删除备份');
          await backups.remove(value);
          break;
        }
        case 'export-backup': {
          const item = backups.item(value);
          const result = await dialog.showSaveDialog(window, { defaultPath: `Pi-Web-backup-${value}.tar.gz`, filters: [{ name: 'Pi Web 备份', extensions: ['tar.gz'] }] });
          if (result.filePath) {
            await fs.copyFile(item.archive, result.filePath);
            await fs.copyFile(item.meta, `${result.filePath}.json`);
          }
          break;
        }
        case 'open-data': await shell.openPath(runtime.root); break;
        case 'open-upstream': safeExternal('https://github.com/agegr/pi-web'); break;
        // The renderer cannot supply an arbitrary URL or executable here.
        case 'open-browser': await shell.openExternal(runtime.browserUrl()); break;
        case 'clear-log': {
          await fs.writeFile(logger.file, '', 'utf8');
          logger.lines = [];
          return { ...state(), logs: '', backups: await backups.list() };
        }
        case 'export-log': {
          const result = await dialog.showSaveDialog(window, { defaultPath: 'Pi-Web-diagnostics.log', filters: [{ name: '日志', extensions: ['log'] }] });
          if (result.filePath) await fs.writeFile(result.filePath, logger.snapshot(), 'utf8');
          break;
        }
        case 'check-desktop-update': return await updates.check();
        case 'download-desktop-update': await updates.download(); break;
        case 'install-desktop-update': return await updates.install();
        default: throw new Error('不支持的操作');
      }
      const items = await backups.list();
      return { ...state(), backups: items };
    } catch (error) { logger.log(error.message); throw new Error(error.message); }
  });
}

async function closeWorkspaceForQuit() {
  const closingView = view;
  loadedPort = null;
  navigation.invalidate();
  notifications?.clear();
  if (!closingView) return;
  const contents = closingView.webContents;
  if (contents && !contents.isDestroyed()) {
    // Hidden pages keep their SSE/file-watch requests open. Next.js waits for
    // those requests before it can exit, so disconnect our client first.
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        contents.removeListener('destroyed', onDestroyed);
        reject(new Error('工作台连接尚未关闭，请重试退出'));
      }, 3000);
      function onDestroyed() { clearTimeout(timer); resolve(); }
      contents.once('destroyed', onDestroyed);
      try { contents.close({ waitForBeforeUnload: false }); }
      catch (error) { clearTimeout(timer); contents.removeListener('destroyed', onDestroyed); reject(error); }
    });
  }
  window?.contentView.removeChildView(closingView);
  if (view === closingView) view = null;
}

async function requestQuit(installUpdate) {
  if (quitPending || quitting) return false;
  quitPending = true;
  updateTray();
  try {
    if (runtime?.busy) {
      if (installUpdate) throw new Error('请等待运行环境维护完成');
      showWindow();
      await dialog.showMessageBox(window, { type: 'info', message: '正在维护运行环境，请完成后再退出。' });
      return;
    }
    try { await runtime?.requireIdle(); }
    catch (error) {
      if (installUpdate) throw error;
      showWindow();
      const answer = await dialog.showMessageBox(window, { type: 'warning', buttons: ['继续运行', '停止并退出'], defaultId: 0, cancelId: 0, message: '仍有任务运行，退出会中断任务。' });
      if (answer.response !== 1) return false;
    }
    if (installUpdate) {
      const answer = await dialog.showMessageBox(window, { type: 'question', buttons: ['取消', '重启并安装'], defaultId: 0, cancelId: 0, message: '重启并安装 Pi Web 软件更新？', detail: '会话和项目文件会保留。' });
      if (answer.response !== 1) return false;
      // Block new desktop actions before the final task/maintenance check.
      quitClosing = true;
      if (runtime?.busy) throw new Error('请等待运行环境维护完成');
      await runtime?.requireIdle();
    }
    quitClosing = true;
    updateTray();
    logger?.log('正在退出：断开工作台连接并停止后台服务');
    await closeWorkspaceForQuit();
    window?.hide();
    await runtime?.shutdown();
    await network?.close();
    await proxyController?.close();
    quitting = true;
    if (installUpdate) {
      app.piUpdating = true;
      installUpdate();
    } else app.quit();
    tray?.destroy();
    return true;
  } catch (error) {
    quitting = false;
    app.piUpdating = false;
    quitClosing = false;
    logger?.log(`退出失败：${error.message}`);
    if (runtime?.status === 'running') await loadChat().catch(failure => logger?.log(`恢复工作台失败：${failure.message}`));
    showWindow();
    if (installUpdate) throw error;
    dialog.showErrorBox('暂时无法退出', error.message);
  } finally {
    quitPending = false;
    if (!quitting) { quitClosing = false; updateTray(); }
  }
}

app.on('before-quit', event => {
  if (quitting || app.piUpdating) return;
  event.preventDefault();
  void requestQuit();
});
app.on('window-all-closed', () => { if (!trayAvailable && !quitting) void requestQuit(); });
