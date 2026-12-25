"use strict";
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
self.addEventListener("message", (event) => {
  const { id, title, options } = event.data;
  event.waitUntil(self.registration.showNotification(title, options).then(
    () => event.source.postMessage({ event: "notification_shown", fields: { id, mode: "worker" } }),
    (error) => event.source.postMessage({ event: "notification_failed", fields: { id, mode: "worker", error: String(error) } }),
  ));
});
