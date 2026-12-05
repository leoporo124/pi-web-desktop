'use strict';

// Desktop-only adapter. Pi Web still decides when/what to notify; no polling,
// second agent event consumer or edits to the installed upstream package.
function isRuntimeUrl(value, port) {
  try {
    const url = new URL(value);
    return Number.isInteger(port) && port > 0 && url.origin === `http://127.0.0.1:${port}` && !url.username && !url.password;
  } catch { return false; }
}

function notificationPayload(value, origin) {
  if (!value || typeof value.id !== 'string' || !/^[\w-]{1,80}$/.test(value.id) || typeof value.title !== 'string' || value.title.length > 256) return null;
  if (value.body !== undefined && (typeof value.body !== 'string' || value.body.length > 2000)) return null;
  if (value.tag !== undefined && (typeof value.tag !== 'string' || value.tag.length > 256)) return null;
  let target = null;
  if (value.url !== undefined) {
    if (typeof value.url !== 'string' || value.url.length > 4096) return null;
    try {
      const url = new URL(value.url, origin);
      // Only the upstream's home/session links, never external links or APIs.
      if (url.origin !== origin || url.username || url.password || url.pathname !== '/' || url.hash || [...url.searchParams.keys()].some(key => key !== 'session')) return null;
      target = url.href;
    } catch { return null; }
  }
  return { id: value.id, title: value.title || 'Pi Web', body: value.body || '', tag: value.tag || '', target };
}

class DesktopNotifications {
  constructor({ Notification, icon, getContext, activate, logger }) {
    Object.assign(this, { Notification, icon, getContext, activate, logger });
    this.items = new Map();
    this.recent = [];
    this.clickRevision = 0;
  }
  trusted(event) {
    const { contents, port, running } = this.getContext();
    return Boolean(running && contents && !contents.isDestroyed() && event.sender === contents && event.senderFrame === contents.mainFrame && isRuntimeUrl(event.senderFrame.url, port));
  }
  send(event, id, type) {
    if (this.trusted(event)) event.sender.send('workspace:notification-event', { id, type });
  }
  show(event, value) {
    if (!this.trusted(event)) return false;
    const payload = notificationPayload(value, new URL(event.senderFrame.url).origin);
    if (!payload) return false;
    // Recheck native foreground state at delivery time as well as the upstream
    // document.hasFocus() check. A queued event must not toast over an active chat.
    if (this.getContext().enabled === false || this.getContext().focused) return 'suppressed';
    if (!this.Notification.isSupported()) return false;
    // A page may display notifications, not flood the host with native objects.
    const now = Date.now();
    this.recent = this.recent.filter(time => now - time < 10_000);
    if (this.recent.length >= 10) return false;
    this.recent.push(now);
    for (const [id, item] of this.items) {
      if (id === payload.id || (payload.tag && item.tag === payload.tag)) this.close(id);
    }
    if (this.items.size >= 20) this.close(this.items.keys().next().value);
    const notification = new this.Notification({ title: payload.title, body: payload.body, icon: this.icon, silent: false });
    this.items.set(payload.id, { notification, tag: payload.tag, event });
    const finish = type => {
      if (this.items.get(payload.id)?.notification !== notification) return;
      // Windows can emit close immediately after click. Deliver the upstream's
      // onclick only after the window is restored, before releasing its object.
      if (type === 'close' && this.items.get(payload.id).clicking) return;
      this.items.delete(payload.id);
      this.send(event, payload.id, type);
    };
    notification.on('click', () => {
      // A toast from an old port/document must not navigate the new runtime.
      const item = this.items.get(payload.id);
      if (item?.notification !== notification || item.clicking || !this.trusted(event)) return;
      item.clicking = true;
      this.clickRevision++;
      void Promise.resolve(this.activate(payload.target)).then(() => {
        this.send(event, payload.id, 'click');
        if (this.items.get(payload.id) === item) this.close(payload.id);
      }).catch(error => { this.logger.log(`通知打开失败：${error.message}`); finish('error'); });
    });
    notification.on('close', () => finish('close'));
    notification.on('failed', (_event, error) => { this.logger.log(`系统通知不可用：${error}`); finish('error'); });
    try { notification.show(); return true; }
    catch (error) { this.logger.log(`系统通知不可用：${error.message}`); finish('error'); return false; }
  }
  handleActivation(details) {
    if (details.type !== 'click' || this.getContext().enabled === false) return;
    const revision = this.clickRevision;
    // Electron dispatches the global COM callback before the live instance's
    // click event. Let the latter route its session; only historical/cold
    // activations with no live object fall back to opening the workspace.
    setImmediate(() => {
      if (this.clickRevision !== revision || this.getContext().enabled === false) return;
      this.clickRevision++;
      void Promise.resolve(this.activate(null)).catch(error => this.logger.log(`通知打开失败：${error.message}`));
    });
  }
  close(id) {
    const item = this.items.get(id);
    if (!item) return;
    this.items.delete(id);
    item.notification.close();
    this.send(item.event, id, 'close');
  }
  clear() {
    for (const id of this.items.keys()) this.close(id);
    this.recent = [];
  }
}

module.exports = { DesktopNotifications, isRuntimeUrl, notificationPayload };
