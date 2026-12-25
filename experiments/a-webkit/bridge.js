// Runs in the page world of every frame at document start, called with {channel, host, bridge, probe}.
// WKWebView has no public API for web notifications, so the page's Notification
// is replaced with one that posts to the native side.
((options) => {
  if (location.hostname !== options.host) return;
  // The native side listens in an isolated world, which shares only the DOM with this one.
  const post = (m) => document.dispatchEvent(new CustomEvent(options.channel, { detail: JSON.stringify(m) }));

  const describe = (f) => { try { return f(); } catch (e) { return `throws ${e.name}`; } };
  if (options.probe) window.__native = {
    Notification: typeof window.Notification,
    permission: describe(() => window.Notification?.permission ?? null),
    PushManager: typeof window.PushManager,
    pushManagerOnWindow: typeof window.pushManager,
    serviceWorker: typeof navigator.serviceWorker,
    showNotification: describe(() => typeof ServiceWorkerRegistration.prototype.showNotification),
    setAppBadge: typeof navigator.setAppBadge,
    mediaDevices: typeof navigator.mediaDevices,
    getDisplayMedia: describe(() => typeof navigator.mediaDevices.getDisplayMedia),
    isSecureContext,
  };
  if (!options.bridge) return;

  const live = new Map();
  let next = 0;
  class Notification extends EventTarget {
    static get permission() { return "granted"; }
    static get maxActions() { return 0; }
    static async requestPermission(callback) { callback?.("granted"); return "granted"; }
    constructor(title, options = {}) {
      super();
      this.title = String(title);
      this.body = options.body ?? "";
      this.tag = options.tag ?? "";
      this.icon = options.icon ?? "";
      this.data = options.data ?? null;
      this.silent = options.silent ?? null;
      this.onclick = this.onshow = this.onclose = this.onerror = null;
      this.__id = `${performance.timeOrigin}-${next++}`;
      live.set(this.__id, this);
      post({ kind: "notification", id: this.__id, title: this.title, body: String(this.body), tag: String(this.tag), silent: !!this.silent, via: options.__via ?? "page", t: Date.now() });
    }
    close() { post({ kind: "close", id: this.__id }); live.delete(this.__id); }
  }
  window.Notification = Notification;
  window.__notificationEvent = (id, type) => {
    const n = live.get(id);
    if (!n) return false;
    const event = new Event(type, { cancelable: true });
    n["on" + type]?.(event);
    n.dispatchEvent(event);
    return true;
  };

  // Reaches calls made from the page only. A service worker has its own global scope.
  if (window.ServiceWorkerRegistration) {
    ServiceWorkerRegistration.prototype.showNotification = async function (title, options = {}) {
      new Notification(title, { ...options, __via: "registration" });
    };
  }
  if (navigator.permissions) {
    const query = navigator.permissions.query.bind(navigator.permissions);
    navigator.permissions.query = async (d) =>
      d?.name === "notifications" ? Object.assign(new EventTarget(), { state: "granted", name: "notifications", onchange: null }) : query(d);
  }
  navigator.setAppBadge = async (n) => post({ kind: "badge", count: n ?? -1 });
  navigator.clearAppBadge = async () => post({ kind: "badge", count: 0 });
})
