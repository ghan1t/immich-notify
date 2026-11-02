import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

// Compile the actual client module in memory, substituting only SvelteKit's build-time dev flag.
// Browser APIs and HTTP storage are fakes so no real permissions or push providers are touched.
let moduleNumber = 0;
async function browser(permission: NotificationPermission, existing = false) {
  const source = (await readFile(new URL('../src/lib/push-client.ts', import.meta.url), 'utf8'))
    .replace("import { dev } from '$app/env';", 'const dev = false;');
  const code = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
  const client = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}#${moduleNumber++}`);
  const win = Object.assign(new EventTarget(), { isSecureContext: true, PushManager: {}, Notification: {} });
  const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const state = { permission, prompts: 0, subscribes: 0, saved: existing, deletes: 0, grantOnPrompt: false, publicKey: 'AQID', unsubscribes: 0, unsubscribeSucceeds: true, failSave: false };
  const subscription = (key = Uint8Array.of(1, 2, 3)) => ({
    options: { applicationServerKey: key.buffer }, toJSON: () => ({ endpoint: 'fake' }),
    unsubscribe: async () => {
      state.unsubscribes++;
      if (!state.unsubscribeSucceeds) return false;
      current = null; return true;
    }
  });
  let current: ReturnType<typeof subscription> | null = existing ? subscription() : null;
  const registration = { pushManager: {
    getSubscription: async () => current,
    subscribe: async (options: { applicationServerKey: Uint8Array<ArrayBuffer> }) => { state.subscribes++; return current = subscription(options.applicationServerKey); }
  } };
  const notification = {
    get permission() { return state.permission; },
    requestPermission: async () => { state.prompts++; if (state.grantOnPrompt) state.permission = 'granted'; return state.permission; }
  };
  const globals = { window: win, document: doc, navigator: { serviceWorker: { register: async () => registration, ready: Promise.resolve(registration) } }, Notification: notification,
    fetch: async (_path: string, options?: RequestInit) => {
      if (options?.method === 'POST') {
        if (state.failSave) return { ok: false, json: async () => ({ message: 'Could not save subscription.' }) };
        state.saved = true;
      }
      if (options?.method === 'DELETE') { state.saved = false; state.deletes++; }
      return { ok: true, json: async () => ({ publicKey: state.publicKey, saved: state.saved }) };
    } };
  const previous = Object.fromEntries(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  return { client, state, win, doc, clearSubscription: () => { current = null; }, restore: () => {
    for (const [key, descriptor] of Object.entries(previous)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  } };
}
const settle = () => new Promise(resolve => setTimeout(resolve, 20));

test('automatic enrollment creates and saves a granted subscription, and restores it on returning to the tab', async () => {
  const b = await browser('granted');
  const stop = b.client.startAutomaticEnrollment();
  try {
    await settle();
    assert.equal(b.state.subscribes, 1); assert.equal(b.state.saved, true); assert.equal(b.state.prompts, 0);
    b.clearSubscription(); b.win.dispatchEvent(new Event('focus')); await settle();
    assert.equal(b.state.subscribes, 2);
    await b.client.pauseEnrollment(); b.clearSubscription();
    b.win.dispatchEvent(new Event('focus')); await settle();
    assert.equal(b.state.subscribes, 2, 'Disable prevents immediate automatic reenrollment');
  } finally { stop(); b.restore(); }
});

test('a prompt blocked until interaction retries once from the first click without an Enable button', async () => {
  const b = await browser('default');
  const stop = b.client.startAutomaticEnrollment();
  try {
    await settle(); assert.equal(b.state.prompts, 1); assert.equal(b.state.subscribes, 0);
    b.state.grantOnPrompt = true; b.doc.dispatchEvent(new Event('click')); await settle();
    assert.equal(b.state.prompts, 2); assert.equal(b.state.subscribes, 1); assert.equal(b.state.saved, true);
    b.doc.dispatchEvent(new Event('click')); await settle(); assert.equal(b.state.prompts, 2);
  } finally { stop(); b.restore(); }
});

test('denied permission removes stale enrollment and recovers after permission changes in browser settings', async () => {
  const b = await browser('denied', true);
  const stop = b.client.startAutomaticEnrollment();
  try {
    await settle(); assert.equal(b.state.prompts, 0); assert.equal(b.state.saved, false); assert.equal(b.state.deletes, 1);
    b.state.permission = 'granted'; b.win.dispatchEvent(new Event('focus')); await settle();
    assert.equal(b.state.saved, true); assert.equal(b.state.prompts, 0);
  } finally { stop(); b.restore(); }
});


test('a cleared server enrollment is restored without replacing a browser subscription with the current VAPID key', async () => {
  const b = await browser('granted', true);
  b.state.saved = false;
  try {
    const result = await b.client.reconcileSubscription(true);
    assert.equal(result.status.saved, true);
    assert.equal(b.state.subscribes, 0);
    assert.equal(b.state.unsubscribes, 0);
    assert.equal(b.state.prompts, 0);
  } finally { b.restore(); }
});

test('a full server reset renews the old VAPID subscription and restores enrollment without another permission prompt', async () => {
  const b = await browser('granted', true);
  b.state.saved = false; b.state.publicKey = 'BAUG';
  const stop = b.client.startAutomaticEnrollment();
  try {
    await settle();
    assert.equal(b.state.saved, true);
    assert.equal(b.state.unsubscribes, 1);
    assert.equal(b.state.subscribes, 1);
    assert.equal(b.state.prompts, 0);
    b.win.dispatchEvent(new Event('focus')); await settle();
    assert.equal(b.state.subscribes, 1, 'the renewed subscription uses the new key');
  } finally { stop(); b.restore(); }
});

test('reset recovery reports unsubscribe/save failures and retries when the browser returns', async () => {
  const b = await browser('granted', true);
  b.state.saved = false; b.state.publicKey = 'BAUG'; b.state.unsubscribeSucceeds = false;
  const errors: string[] = [];
  b.win.addEventListener('push-status-change', event => {
    if ((event as CustomEvent).detail) errors.push((event as CustomEvent).detail);
  });
  const stop = b.client.startAutomaticEnrollment();
  try {
    await settle();
    assert.equal(b.state.saved, false); assert.equal(b.state.subscribes, 0);
    assert.match(errors.at(-1)!, /Could not renew/);
    b.state.unsubscribeSucceeds = true; b.state.failSave = true;
    b.win.dispatchEvent(new Event('focus')); await settle();
    assert.equal(b.state.saved, false); assert.equal(b.state.subscribes, 1);
    assert.match(errors.at(-1)!, /Could not save/);
    b.state.failSave = false;
    b.win.dispatchEvent(new Event('focus')); await settle();
    assert.equal(b.state.saved, true); assert.equal(b.state.subscribes, 1);
  } finally { stop(); b.restore(); }
});
