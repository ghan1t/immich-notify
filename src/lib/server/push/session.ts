import { randomBytes } from 'node:crypto';
import { error, type RequestEvent } from '@sveltejs/kit';
import { deviceStorageId } from '../auth/device';

export function sessionId(event: RequestEvent, create = false) {
  const name = event.locals.accessIdentity ? 'push-device' : 'local-push-device';
  const scope = (id: string) => deviceStorageId(id, event.locals.accessIdentity);
  const existing = event.cookies.get(name);
  if (existing && /^[A-Za-z0-9_-]{43}$/.test(existing)) return scope(existing);
  if (!create) return undefined;
  const id = randomBytes(32).toString('base64url');
  event.cookies.set(name, id, {
    path: '/', httpOnly: true, sameSite: 'strict', secure: event.url.protocol === 'https:', maxAge: 60 * 60 * 24 * 365
  });
  return scope(id);
}

export function requireSameOrigin(event: RequestEvent) {
  if (event.request.headers.get('origin') !== event.url.origin) error(403, 'Same-origin browser request required.');
}

export async function subscriptionBody(event: RequestEvent) {
  if (!event.request.headers.get('content-type')?.startsWith('application/json')) error(415, 'JSON required.');
  // Bound the actual stream, including requests without Content-Length.
  const reader = event.request.body?.getReader();
  if (!reader) error(400, 'Subscription required.');
  let size = 0;
  const chunks: Uint8Array[] = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 8192) { await reader.cancel(); error(413, 'Subscription too large.'); }
    chunks.push(value);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown; }
  catch { error(400, 'Invalid JSON.'); }
}
