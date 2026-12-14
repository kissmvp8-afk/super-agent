'use strict';
// The phone page's service worker: it only shows the notifications this computer sends (push.js) and opens the page at the
// request a tapped one is about. No caching, no fetching: the page still always comes fresh from the computer.
// VERSION goes up whenever the page changes shape (2026-12-13: the project page became one chat room), so a page already on the
// home screen takes the new worker at once instead of running half old, half new.
const VERSION = 'classic-font-2026-12-14';   // 2026-12-14: the phone took the computer's classic look
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('message', event => { if (event.data === 'version' && event.source) event.source.postMessage({ version: VERSION }); });
self.addEventListener('push', event => {
  let m = {};
  try { m = event.data ? event.data.json() : {}; } catch { m = {}; }
  event.waitUntil(self.registration.showNotification(String(m.title || 'Super Agent'), {
    body: String(m.body || ''), tag: m.tag ? String(m.tag) : undefined, icon: 'icon.svg', badge: 'icon.svg',
    data: { url: typeof m.url === 'string' && m.url.startsWith('/') ? m.url : '/' },
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const url = new URL((event.notification.data && event.notification.data.url) || '/', self.location.origin).href;
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    const page = list.find(c => new URL(c.url).origin === self.location.origin);
    if (page) {
      page.postMessage({ open: url });
      return page.focus();
    }
    return self.clients.openWindow(url);
  }));
});
