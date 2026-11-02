import { self as worker } from '$app/service-worker';
import { notificationContent, notificationTarget } from '../lib/push-notification';

worker.addEventListener('install', (event) => event.waitUntil(worker.skipWaiting()));
worker.addEventListener('activate', (event) => event.waitUntil(worker.clients.claim()));

worker.addEventListener('push', (event) => {
  let payload: unknown;
  try {
    payload = event.data?.json();
  } catch { /* Show a fallback notification. */ }
  const { title, options } = notificationContent(payload, worker.location.origin);
  event.waitUntil(worker.registration.showNotification(title, options));
});

worker.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = notificationTarget(event.notification.data, worker.location.origin);
  event.waitUntil((async () => {
    const windows = await worker.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const existing = windows.find((client) => new URL(client.url).origin === target.origin);
    if (existing) {
      const navigated = await existing.navigate(target.href);
      if (navigated) { await navigated.focus(); return; }
    }
    await worker.clients.openWindow(target.href);
  })());
});
