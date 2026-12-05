'use strict';

const { EventEmitter } = require('node:events');
const { DEFAULT_UPDATE_FEED } = require('./release-source.cjs');

class DesktopUpdates extends EventEmitter {
  constructor({ settings, logger, app, installUpdate, createUpdater }) {
    super();
    Object.assign(this, { settings, logger, app, installUpdate });
    this.createUpdater = createUpdater || (options => new (require('electron-updater').NsisUpdater)(options));
    this.updater = null;
    this.state = { status: 'idle', version: '', progress: 0, error: '' };
  }
  snapshot() { return { ...this.state, configured: true }; }
  update(values) { Object.assign(this.state, values); this.emit('state', this.snapshot()); }
  reset() {
    if (this.state.status === 'downloading') throw new Error('正在下载软件更新，暂不能更换更新源');
    this.updater?.removeAllListeners();
    this.updater = null;
    this.update({ status: 'idle', error: '', progress: 0, version: '' });
  }
  getUpdater() {
    if (!this.app.isPackaged) throw new Error('软件自身更新需在已安装的版本中验证');
    if (this.updater) return this.updater;
    const updater = this.createUpdater({ provider: 'generic', url: this.settings.value.updateFeed || DEFAULT_UPDATE_FEED });
    updater.autoDownload = false;
    updater.autoInstallOnAppQuit = false;
    updater.allowPrerelease = false;
    updater.allowDowngrade = false;
    updater.disableWebInstaller = true;
    // Releases intentionally contain only the installer, without blockmap files.
    updater.disableDifferentialDownload = true;
    updater.logger = { info: message => this.logger.log(message), warn: message => this.logger.log(message), error: message => this.logger.log(message), debug: () => {} };
    updater.on('checking-for-update', () => this.update({ status: 'checking', error: '' }));
    updater.on('update-available', info => this.update({ status: 'available', version: info.version }));
    updater.on('update-not-available', () => this.update({ status: 'current', error: '' }));
    updater.on('download-progress', info => this.update({ status: 'downloading', progress: Math.round(info.percent) }));
    updater.on('update-downloaded', info => this.update({ status: 'downloaded', version: info.version, progress: 100 }));
    updater.on('error', error => { this.logger.log(error.message); this.update({ status: 'error', error: error.message }); });
    this.updater = updater;
    return updater;
  }
  async check() {
    if (['checking', 'downloading'].includes(this.state.status)) throw new Error('更新操作正在进行');
    try { await this.getUpdater().checkForUpdates(); }
    catch (error) { this.update({ status: 'error', error: error.message }); throw error; }
    return this.snapshot();
  }
  async download() {
    if (this.state.status !== 'available') throw new Error('请先检查软件更新');
    this.update({ status: 'downloading', progress: 0, error: '' });
    try { await this.getUpdater().downloadUpdate(); }
    catch (error) { this.update({ status: 'error', error: error.message }); throw error; }
  }
  async install() {
    if (this.state.status !== 'downloaded') throw new Error('请先下载更新');
    const updater = this.getUpdater();
    return this.installUpdate(() => updater.quitAndInstall(false, true));
  }
}

module.exports = { DesktopUpdates };
