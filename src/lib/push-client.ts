import { dev } from '$app/env';

interface ServerStatus {
  publicKey: string;
  saved: boolean;
  savedAt: string | null;
  deviceCount: number;
}

export async function api<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(path, options);
  const result = await response.json().catch(() => ({ message: `Request failed (${response.status}).` }));
  if (!response.ok) throw new Error(result.message || `Request failed (${response.status}).`);
  return result as T;
}

export function supported() {
  return window.isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

export async function readyWorker(): Promise<ServiceWorkerRegistration> {
  // Register explicitly so activation errors are reported to the browser.
  await navigator.serviceWorker.register('/service-worker.js', { type: dev ? 'module' : 'classic' });
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      navigator.serviceWorker.ready,
      new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(new Error('Service worker did not activate. Reload and try again.')), 15_000); })
    ]);
  } finally { clearTimeout(timeout); }
}

export function applicationServerKey(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

async function saveSubscription(subscription: PushSubscription) {
  return api<{ saved: boolean }>('/api/push/subscriptions', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(subscription.toJSON())
  });
}

let disabledForVisit = false;
let reconciliation: ReturnType<typeof reconcile> | undefined;

export async function pauseEnrollment() {
  disabledForVisit = true;
  await reconciliation?.catch(() => undefined);
}

export function reconcileSubscription(enroll = false) {
  const next = (reconciliation ?? Promise.resolve()).catch(() => undefined).then(() => reconcile(enroll));
  reconciliation = next;
  return next;
}

export function startAutomaticEnrollment() {
  if (!supported()) return () => {};
  let running = false;
  let prompted = false;
  async function check(interaction = false) {
    if (running || disabledForVisit || document.visibilityState !== 'visible') return;
    running = true;
    try {
      if (Notification.permission === 'default' && (!prompted || interaction)) {
        prompted = true;
        // Call synchronously from the interaction before any network work.
        await Notification.requestPermission();
      }
      await reconcileSubscription(true);
      window.dispatchEvent(new Event('push-status-change'));
    } catch (error) { window.dispatchEvent(new CustomEvent('push-status-change', { detail: error instanceof Error ? error.message : 'Could not enroll this browser.' })); }
    finally { running = false; }
  }
  const visible = () => { void check(); };
  const interact = () => {
    if (running || Notification.permission !== 'default') return;
    document.removeEventListener('click', interact);
    document.removeEventListener('keydown', interact);
    void check(true);
  };
  void check();
  window.addEventListener('focus', visible);
  document.addEventListener('visibilitychange', visible);
  document.addEventListener('click', interact);
  document.addEventListener('keydown', interact);
  return () => {
    window.removeEventListener('focus', visible);
    document.removeEventListener('visibilitychange', visible);
    document.removeEventListener('click', interact);
    document.removeEventListener('keydown', interact);
  };
}

async function reconcile(enroll: boolean) {
  let status = await api<ServerStatus>('/api/push/subscriptions');
  const registration = await readyWorker();
  let subscription = await registration.pushManager.getSubscription();
  if (subscription && Notification.permission === 'granted') {
    const existingKey = subscription.options.applicationServerKey;
    const expectedKey = applicationServerKey(status.publicKey);
    if (existingKey && (existingKey.byteLength !== expectedKey.byteLength || !new Uint8Array(existingKey).every((byte, index) => byte === expectedKey[index]))) {
      if (!enroll || disabledForVisit) throw new Error('This browser’s notification subscription needs to be renewed. Reopen the site to reconnect.');
      // A reset server has new VAPID keys, but browser permission/subscriptions survive.
      // Release the old key before subscribing with the current server key.
      if (!await subscription.unsubscribe()) throw new Error('Could not renew this browser’s notification subscription. Reload to try again.');
      subscription = null;
    }
  }
  if (!subscription && enroll && !disabledForVisit && Notification.permission === 'granted') {
    subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: applicationServerKey(status.publicKey) });
  }
  if (subscription && Notification.permission === 'granted') {
    await saveSubscription(subscription);
    status = await api<ServerStatus>('/api/push/subscriptions');
  } else if (status.saved) {
    await api('/api/push/subscriptions', { method: 'DELETE' });
    status = await api<ServerStatus>('/api/push/subscriptions');
  }
  return { status, subscribed: !!subscription && Notification.permission === 'granted', permission: Notification.permission };
}
