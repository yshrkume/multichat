self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(clients.claim()));
self.addEventListener("message", (e) => e.waitUntil((async () => {
  const r = { Notification: typeof self.Notification, permission: self.Notification?.permission ?? null, pushManager: typeof self.registration.pushManager, showNotification: typeof self.registration.showNotification };
  try { await self.registration.showNotification("Service Worker から", { body: "sw", tag: "sw" }); r.result = "resolved"; } catch (x) { r.result = `${x.name}: ${x.message}`; }
  try { r.list = (await self.registration.getNotifications()).length; } catch (x) { r.list = String(x); }
  e.source.postMessage(r);
})()));
