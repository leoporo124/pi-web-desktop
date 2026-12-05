'use strict';

// The workspace receives only this notification capability. Never expose the
// management preload, Node, arbitrary IPC channels, files or runtime credentials.
const { contextBridge, ipcRenderer } = require('electron');
if (process.isMainFrame) {
  contextBridge.exposeInMainWorld('piNotifications', {
    show: value => ipcRenderer.invoke('workspace:notify', value),
    close: id => ipcRenderer.send('workspace:notification-close', id),
    attention: () => ipcRenderer.invoke('workspace:attention'),
    subscribe: callback => {
      ipcRenderer.on('workspace:notification-event', (_event, value) => callback(value));
    },
  });
  contextBridge.executeInMainWorld({ func: () => {
    const bridge = window.piNotifications;
    const instances = new Map();
    let nextId = 0;
    // backgroundThrottling=false keeps tasks/events alive in the tray, but also
    // makes Chromium report hidden views as visible. Use native host attention
    // for the upstream's existing document.hasFocus() check; no agent logic fork.
    let hostFocused = false;
    const hasFocus = document.hasFocus.bind(document);
    Object.defineProperty(document, 'hasFocus', { value: () => hostFocused && hasFocus(), configurable: true });
    let attentionUpdated = false;
    void bridge.attention().then(focused => { if (!attentionUpdated) hostFocused = focused; }).catch(() => {});
    class DesktopNotification extends EventTarget {
      static get permission() { return 'granted'; }
      static get maxActions() { return 0; }
      static requestPermission(callback) {
        if (typeof callback === 'function') callback('granted');
        return Promise.resolve('granted');
      }
      constructor(title, options = {}) {
        super();
        this.id = `toast-${++nextId}`;
        this.title = String(title);
        this.body = String(options.body || '');
        this.tag = String(options.tag || '');
        this.data = options.data;
        this.onclick = this.onclose = this.onshow = this.onerror = null;
        this.closed = false;
        instances.set(this.id, this);
        // The upstream service-worker path supplies the session URL; the window
        // path supplies its own onclick callback, which we preserve unchanged.
        this.delivery = bridge.show({ id: this.id, title: this.title, body: this.body, tag: this.tag,
          ...(options.data?.url ? { url: options.data.url } : {}) }).then(ok => {
          if (this.closed) return ok;
          if (ok === 'suppressed') {
            this.closed = true;
            instances.delete(this.id);
            this.emit('close');
            return true;
          }
          this.emit(ok ? 'show' : 'error');
          if (!ok) { instances.delete(this.id); this.closed = true; }
          return ok;
        }).catch(() => {
          if (!this.closed) this.emit('error');
          instances.delete(this.id);
          this.closed = true;
          return false;
        });
      }
      emit(type) {
        const event = new Event(type);
        this.dispatchEvent(event);
        if (typeof this[`on${type}`] === 'function') this[`on${type}`].call(this, event);
      }
      close() {
        if (this.closed) return;
        this.closed = true;
        instances.delete(this.id);
        bridge.close(this.id);
        this.emit('close');
      }
    }
    bridge.subscribe(({ id, type, focused }) => {
      if (type === 'attention') { attentionUpdated = true; hostFocused = focused; return; }
      const item = instances.get(id);
      if (!item || item.closed || !['click', 'close', 'error'].includes(type)) return;
      item.emit(type);
      if (type !== 'click') { item.closed = true; instances.delete(id); }
    });
    Object.defineProperty(window, 'Notification', { value: DesktopNotification, configurable: true });
    if (typeof ServiceWorkerRegistration !== 'undefined') {
      ServiceWorkerRegistration.prototype.showNotification = function(title, options) {
        return new DesktopNotification(title, options).delivery.then(ok => {
          if (!ok) throw new Error('Desktop notification unavailable');
        });
      };
    }
  } });
}
