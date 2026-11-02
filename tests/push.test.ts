import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { StoredSubscription } from '../src/lib/server/push/storage';
import { TestPushStorage as PushStorage } from './fixtures/push-storage';
import { localEmail } from './fixtures/identity';
import { notificationContent } from '../src/lib/push-notification';
import { PushService, mentionPushPayload, pushTtlSeconds } from '../src/lib/server/push/PushService';
import { validateSubscription } from '../src/lib/server/push/validation';
import { sampleMention } from './fixtures/mention';

function keys() {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = privateKey.export({ format: 'jwk' });
  const publicKey = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, 'base64url'), Buffer.from(jwk.y!, 'base64url')]).toString('base64url');
  return { publicKey, privateKey: jwk.d! };
}

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'immich-push-'));
  const config = { ...keys(), subject: 'mailto:localhost@example.com' };
  await writeFile(join(directory, 'push-config.json'), JSON.stringify(config), { mode: 0o600 });
  const storage = new PushStorage(directory);
  const record: StoredSubscription = {
    id: randomBytes(32).toString('base64url'), owner: localEmail(), origin: 'http://localhost:5173', savedAt: new Date().toISOString(),
    subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/test-only', expirationTime: null,
      keys: { p256dh: keys().publicKey, auth: randomBytes(16).toString('base64url') } }
  };
  await storage.save(record);
  return { directory, storage, record, config };
}

test('subscription validation rejects local destinations and malformed keys', async () => {
  const f = await fixture();
  try {
    assert.deepEqual(validateSubscription(f.record.subscription), f.record.subscription);
    for (const endpoint of ['http://fcm.googleapis.com/test', 'https://127.0.0.1/test', 'https://fcm.googleapis.com.evil.test/test', 'https://fcm.googleapis.com:8443/test', 'https://user@fcm.googleapis.com/test']) {
      assert.throws(() => validateSubscription({ ...f.record.subscription, endpoint }));
    }
    assert.throws(() => validateSubscription({ ...f.record.subscription, keys: { p256dh: 'bad', auth: 'bad' } }));
  } finally { await rm(f.directory, { recursive: true }); }
});

test('saved subscriptions and keys survive storage restart', async () => {
  const f = await fixture();
  try {
    const restarted = new PushStorage(f.directory);
    assert.deepEqual(await restarted.get(f.record.id, f.record.origin), f.record);
    assert.deepEqual(await restarted.config(), f.config);
    assert.equal((await stat(join(f.directory, 'immich-notify.sqlite'))).mode & 0o777, 0o600);
    await f.storage.remove(f.record.id, f.record.origin);
  } finally { await rm(f.directory, { recursive: true }); }
});

test('push TTL defaults to 24 hours and accepts non-negative integer seconds', () => {
  assert.equal(pushTtlSeconds({}), 86400);
  assert.equal(pushTtlSeconds({ PUSH_TTL_SECONDS: '3600' }), 3600);
  assert.equal(pushTtlSeconds({ PUSH_TTL_SECONDS: '0' }), 0);
  for (const value of ['', 'invalid', '-1', '1.5', 'Infinity', '9007199254740992']) {
    assert.equal(pushTtlSeconds({ PUSH_TTL_SECONDS: value }), 86400);
  }
});

test('configured TTL reaches the push provider', async () => {
  const f = await fixture();
  const previous = process.env.PUSH_TTL_SECONDS;
  try {
    process.env.PUSH_TTL_SECONDS = '7200';
    let requests = 0;
    const service = new PushService(f.storage, async (_input, init) => {
      requests++;
      const headers = new Headers(init?.headers);
      assert.equal(headers.get('ttl'), '7200');
      assert.equal(headers.get('urgency'), 'high');
      return new Response(null, { status: 201 });
    });
    const result = await service.sendMention(await f.storage.createMention(f.record.owner, f.record.origin, sampleMention));
    assert.equal(requests, 1);
    assert.equal(result.accepted, true);
  } finally {
    if (previous === undefined) delete process.env.PUSH_TTL_SECONDS;
    else process.env.PUSH_TTL_SECONDS = previous;
    await rm(f.directory, { recursive: true });
  }
});

test('real library builds encrypted VAPID request; provider acceptance never implies display', async () => {
  const f = await fixture();
  try {
    let requests = 0;
    const request: typeof fetch = async (input, init) => {
      requests++;
      assert.equal(input, f.record.subscription.endpoint);
      assert.equal(init?.redirect, 'error');
      const headers = new Headers(init?.headers);
      assert.equal(headers.get('content-encoding'), 'aes128gcm');
      assert.match(headers.get('authorization')!, /^vapid /);
      assert.equal(headers.get('ttl'), String(pushTtlSeconds()));
      assert.equal(headers.get('urgency'), 'high');
      assert.equal((init?.body as Uint8Array).byteLength, 4096);
      assert.ok(!Buffer.from(init?.body as Uint8Array).includes(Buffer.from(sampleMention.comment)));
      return new Response(null, { status: 201 });
    };
    const result = await new PushService(f.storage, request).sendMention(await f.storage.createMention(f.record.owner, f.record.origin, sampleMention));
    assert.equal(requests, 1);
    assert.equal(result.deliveries[0].providerStatus, 201);
    assert.equal(result.accepted, true);
    assert.equal(result.displayConfirmed, false);
  } finally { await rm(f.directory, { recursive: true }); }
});

test('404/410 remove expired subscriptions; temporary failure retains them without retrying', async () => {
  for (const status of [404, 410, 429, 503]) {
    const f = await fixture();
    try {
      const result = await new PushService(f.storage, async () => new Response(null, { status })).sendMention(await f.storage.createMention(f.record.owner, f.record.origin, sampleMention));
      const permanent = status === 404 || status === 410;
      assert.equal(result.deliveries[0].state === 'expired', permanent);
      assert.equal(!!await f.storage.get(f.record.id, f.record.origin), !permanent);
      assert.deepEqual(JSON.parse(await readFile(join(f.directory, 'push-config.json'), 'utf8')), f.config);
    } finally { await rm(f.directory, { recursive: true }); }
  }
});


test('one mention fans out to two devices; retry backoff survives restart without duplicating the inbox', async () => {
  const f = await fixture();
  const now = Date.now() + 60_000;
  try {
    const second = { ...f.record, id: 'second-device', subscription: { ...f.record.subscription, endpoint: 'https://fcm.googleapis.com/fcm/send/second' } };
    await f.storage.save(second);
    let requests = 0;
    const request: typeof fetch = async () => {
      requests++;
      return new Response(null, { status: requests === 2 ? 503 : 201, headers: requests === 2 ? { 'Retry-After': '30' } : {} });
    };
    const mention = await f.storage.createMention(f.record.owner!, f.record.origin, sampleMention, now);
    const result = await new PushService(f.storage, request).sendMention(mention, now);
    assert.equal(result.acceptedCount, 1); assert.equal(result.pendingCount, 1); assert.equal(requests, 2);
    const restarted = new PushStorage(f.directory);
    await new PushService(restarted, request).sendMention(mention, now + 10_000);
    assert.equal(requests, 2, 'Retry-After is respected');
    const retried = await new PushService(restarted, request).sendMention(mention, now + 30_000);
    assert.equal(requests, 3); assert.equal(retried.acceptedCount, 2);
    assert.equal((await restarted.inbox(f.record.owner!, f.record.origin)).length, 1);
    await restarted.markRead(mention.id, f.record.owner!, f.record.origin);
    assert.ok((await new PushStorage(f.directory).mention(mention.id, f.record.owner!, f.record.origin))?.readAt);
    const foreign = localEmail('bob');
    assert.equal(await restarted.mention(mention.id, foreign, f.record.origin), undefined);
    assert.equal(await restarted.markRead(mention.id, foreign, f.record.origin), false);
    assert.deepEqual(await restarted.inbox(foreign, f.record.origin), []);
    assert.deepEqual(await restarted.inbox(f.record.owner!, 'https://other.test'), []);
    await restarted.remove(second.id, second.origin);
    const next = await restarted.createMention(f.record.owner!, f.record.origin, sampleMention);
    assert.equal((await restarted.deliveries(next.id)).length, 1, 'disabled device has no new job');
  } finally { await rm(f.directory, { recursive: true }); }
});

test('permanent failures remove devices; transient retries are bounded and keep the mention', async () => {
  for (const status of [404, 410, 429, 503]) {
    const f = await fixture();
    try {
      const mention = await f.storage.createMention(f.record.owner!, f.record.origin, sampleMention);
      let requests = 0;
      const service = new PushService(f.storage, async () => { requests++; return new Response(null, { status }); });
      const now = Date.now() + 60_000;
      for (const offset of [0, 10_000, 30_000, 120_000]) await service.sendMention(mention, now + offset);
      const permanent = status === 404 || status === 410;
      assert.equal(requests, permanent ? 1 : 3);
      assert.equal((await f.storage.deliveries(mention.id))[0].state, permanent ? 'expired' : 'failed');
      assert.equal(!!await f.storage.get(f.record.id, f.record.origin), !permanent);
      assert.equal((await f.storage.inbox(f.record.owner!, f.record.origin)).length, 1);
    } finally { await rm(f.directory, { recursive: true }); }
  }
});

test('concurrent delivery calls claim each device once; endpoint cannot move to another owner', async () => {
  const f = await fixture();
  try {
    await assert.rejects(f.storage.save({ ...f.record, id: 'foreign', owner: 'foreign' }));
    await assert.rejects(f.storage.save({ ...f.record, owner: 'foreign' }));
    const mention = await f.storage.createMention(f.record.owner!, f.record.origin, sampleMention);
    let requests = 0;
    const service = new PushService(f.storage, async () => { requests++; return new Response(null, { status: 201 }); });
    await Promise.all([service.sendMention(mention), new PushService(new PushStorage(f.directory), async () => { requests++; return new Response(null, { status: 201 }); }).sendMention(mention)]);
    assert.equal(requests, 1);
    assert.equal((await f.storage.inbox(f.record.owner!, f.record.origin)).length, 1);
  } finally { await rm(f.directory, { recursive: true }); }
});


test('network failures and interrupted attempts retain durable bounded jobs', async () => {
  const f = await fixture();
  try {
    const now = Date.now() + 60_000;
    const mention = await f.storage.createMention(f.record.owner!, f.record.origin, sampleMention);
    const service = new PushService(f.storage, async () => { throw new Error('offline'); });
    await service.sendMention(mention, now);
    let job = (await f.storage.deliveries(mention.id))[0];
    assert.equal(job.state, 'pending'); assert.equal(job.attempts, 1); assert.equal(job.providerStatus, null);
    assert.equal(await f.storage.claimDelivery(mention.id, f.record.id, f.record.origin, now + 9_999), false);
    assert.equal(await f.storage.claimDelivery(mention.id, f.record.id, f.record.origin, now + 10_000), true);
    // Simulate a process crash after claiming: another process must wait for the claim lease.
    const restarted = new PushStorage(f.directory);
    assert.equal(await restarted.claimDelivery(mention.id, f.record.id, f.record.origin, now + 69_999), false);
    assert.equal(await restarted.claimDelivery(mention.id, f.record.id, f.record.origin, now + 70_000), true);
    assert.equal(await restarted.claimDelivery(mention.id, f.record.id, f.record.origin, now + 130_000), false);
    job = (await restarted.deliveries(mention.id))[0];
    assert.equal(job.state, 'failed'); assert.equal(job.attempts, 3);
    assert.equal((await restarted.inbox(f.record.owner!, f.record.origin)).length, 1);
  } finally { await rm(f.directory, { recursive: true }); }
});

test('an expired old endpoint cannot remove a renewed subscription', async () => {
  const f = await fixture();
  try {
    const service = new PushService(f.storage, async () => {
      await f.storage.save({ ...f.record, subscription: { ...f.record.subscription, endpoint: 'https://fcm.googleapis.com/fcm/send/renewed' } });
      return new Response(null, { status: 410 });
    });
    await service.sendMention(await f.storage.createMention(f.record.owner, f.record.origin, sampleMention));
    assert.equal((await f.storage.get(f.record.id, f.record.origin))?.subscription.endpoint, 'https://fcm.googleapis.com/fcm/send/renewed');
  } finally { await rm(f.directory, { recursive: true }); }
});

test('photo pushes reference the private image proxy and album comments remain text-only', () => {
  const mention = { id: 'fa3a969d-1e11-4a11-8a11-111111111111', owner: 'test@example.test', origin: 'https://notify.example',
    author: 'Author', comment: '@test photo', album: 'Album', createdAt: new Date().toISOString(), readAt: null,
    source: 'http://127.0.0.1:2283/api/', assetId: '66666666-6666-4666-8666-666666666666' };
  const payload = mentionPushPayload(mention);
  const imagePath = /^\/api\/mentions\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/thumbnail$/;
  assert.ok(imagePath.test(payload.image!));
  assert.equal(notificationContent(payload, mention.origin).options.image, mention.origin + payload.image);
  assert.equal(mentionPushPayload({ ...mention, assetId: null }).image, undefined, 'album comments stay text-only');
});

