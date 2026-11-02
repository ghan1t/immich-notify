import { createPublicKey } from 'node:crypto';
import type { Subscription } from './storage';

export function isLoopback(hostname: string) {
  return ['localhost', '127.0.0.1', '[::1]', '::1', '::ffff:127.0.0.1'].includes(hostname);
}

export function validateSubscription(input: unknown): Subscription {
  if (!input || typeof input !== 'object') throw new Error('Invalid subscription.');
  const value = input as Partial<Subscription>;
  if (typeof value.endpoint !== 'string' || value.endpoint.length > 4096) throw new Error('Invalid endpoint.');
  const endpoint = new URL(value.endpoint);
  // Restrict outbound requests to known browser push providers; never follow redirects.
  const allowed = ['fcm.googleapis.com', 'updates.push.services.mozilla.com', 'web.push.apple.com'];
  const mozillaShard = /^[a-z0-9-]+\.push\.services\.mozilla\.com$/;
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.hash ||
      (endpoint.port && endpoint.port !== '443') ||
      (!allowed.includes(endpoint.hostname) && !mozillaShard.test(endpoint.hostname))) {
    throw new Error('Unrecognized push provider. Use desktop Chrome, Firefox or Safari.');
  }
  const keys = value.keys;
  if (!keys || typeof keys.p256dh !== 'string' || typeof keys.auth !== 'string' ||
      !/^[A-Za-z0-9_-]+={0,2}$/.test(keys.p256dh) || !/^[A-Za-z0-9_-]+={0,2}$/.test(keys.auth)) {
    throw new Error('Invalid subscription keys.');
  }
  const publicKey = Buffer.from(keys.p256dh, 'base64url');
  if (publicKey.length !== 65 || publicKey[0] !== 4 || Buffer.from(keys.auth, 'base64url').length !== 16) {
    throw new Error('Invalid subscription key lengths.');
  }
  createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: publicKey.subarray(1, 33).toString('base64url'), y: publicKey.subarray(33).toString('base64url') }, format: 'jwk' });
  if (value.expirationTime != null && (typeof value.expirationTime !== 'number' || !Number.isFinite(value.expirationTime))) {
    throw new Error('Invalid expiration time.');
  }
  return { endpoint: endpoint.href, expirationTime: value.expirationTime ?? null, keys: { p256dh: keys.p256dh, auth: keys.auth } };
}
