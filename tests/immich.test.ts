import { type ActivityResponseDto } from '@immich/sdk';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { ImmichClient, parseAlbum, parseActivities, watchedAlbums } from '../src/lib/server/immich/client';
import { parseConfig, immichConfig } from '../src/lib/server/immich/config';
import { ImmichStorage } from '../src/lib/server/immich/storage';
import { CommentWatcher } from '../src/lib/server/immich/watcher';
import { authorizedActivity, accessibleAlbums, ImmichNotFound } from '../src/lib/server/immich/access';
import { lanGet, privateAddress } from '../src/lib/server/immich/transport';
import { ids, rawAlbum, rawActivity, fixtureKey } from './fixtures/immich';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { PushService } from '../src/lib/server/push/PushService';
import { mentionedAliases, parseAliases } from '../src/lib/server/immich/mentions';

function pushKeys() {
  const jwk = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ format: 'jwk' });
  return { publicKey: Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, 'base64url'), Buffer.from(jwk.y!, 'base64url')]).toString('base64url'), privateKey: jwk.d! };
}
class Stage6Storage extends ImmichStorage {
  due() { this.database(db => db.exec("UPDATE deliveries SET nextAttemptAt=0 WHERE state='pending'")); }
  failCommit(enable: boolean) { this.database(db => db.exec(enable ? "CREATE TRIGGER fail_job BEFORE INSERT ON deliveries BEGIN SELECT RAISE(ABORT, 'test interruption'); END" : 'DROP TRIGGER fail_job')); }
}
async function mentionFixture() {
  const dir = await directory(); const f = setup(); const storage = new Stage6Storage(dir);
  f.state.albums = [rawAlbum()];
  f.config.users = [{ email: 'alice@example.test', immichUserId: ids.alice, aliases: ['Alice'] }, { email: 'owner@example.test', immichUserId: ids.owner, aliases: ['owner'] }, { email: 'bob@example.test', immichUserId: ids.bob, aliases: ['bob'] }, { email: 'unknown@example.test', immichUserId: ids.alice, aliases: ['unknown'] }];
  await writeFile(join(dir, 'push-config.json'), JSON.stringify({ ...pushKeys(), subject: 'mailto:test@example.test' }));
  for (const [id, owner] of [['alice-1', 'alice@example.test'], ['alice-2', 'alice@example.test'], ['owner-1', 'owner@example.test'], ['bob-1', 'bob@example.test']]) {
    await storage.save({ id, owner, origin: 'http://localhost:5173', savedAt: new Date().toISOString(), subscription: { endpoint: `https://fcm.googleapis.com/fcm/send/${id}`, expirationTime: null, keys: { p256dh: pushKeys().publicKey, auth: randomBytes(16).toString('base64url') } } });
  }
  const sent: string[] = []; let status = 201;
  const service = new PushService(storage, async (url, init) => {
    sent.push(String(url));
    assert.equal(new Headers(init?.headers).get('content-encoding'), 'aes128gcm');
    assert.match(new Headers(init?.headers).get('authorization')!, /^vapid /);
    assert.equal((init?.body as Uint8Array).byteLength, 4096);
    assert.ok((await storage.inbox('alice@example.test', 'http://localhost:5173')).length, 'inbox is committed before network delivery');
    return new Response(null, { status });
  });
  const watcher = () => new CommentWatcher(f.config, f.api, storage, 'http://localhost:5173', service);
  return { ...f, dir, storage, sent, watcher, status: (value: number) => { status = value; } };
}

test('mention handles match whole tokens with deterministic case folding and reject ambiguous aliases', () => {
  assert.deepEqual(parseAliases(['Alice', 'ALICE', 'alice_phone']), ['Alice', 'alice_phone']);
  for (const value of [['@alice'], ['Alice Smith'], ['ál­ice'], [''], Array(21).fill('alice')]) assert.throws(() => parseAliases(value));
  const matches = mentionedAliases('@Alice, @ALICE! (@owner) @Aliceson @alice-phone @alice_phone x@alice.com word@alice @@alice @aliceé @Ａｌｉｃｅ');
  assert.deepEqual([...matches].sort(), ['owner', 'alice', 'alice-phone', 'alice_phone', 'aliceson'].sort());
  assert.equal(mentionedAliases('No mention here').size, 0);
});

test('new comments create one persistent mention per registered member and encrypted push per device, without baseline or replay pushes', async () => {
  const f = await mentionFixture();
  try {
    assert.equal((await f.watcher().scan()).mentionsCreated, 0);
    assert.equal(f.sent.length, 0);
    f.state.activities.push({ ...rawActivity(), comment: '@AlIcE @alice @owner @bob @unknown look here!' });
    const result = await f.watcher().scan();
    assert.equal(result.mentionsCreated, 2); assert.equal(result.pushSent, 3);
    assert.equal(f.sent.length, 3);
    const [mention] = await f.storage.inbox('alice@example.test', 'http://localhost:5173');
    assert.equal(mention.source, f.config.url); assert.equal(mention.albumId, ids.album); assert.equal(mention.assetId, ids.asset);
    assert.equal((await f.storage.inbox('bob@example.test', 'http://localhost:5173')).length, 0, 'named non-member cannot receive private data');
    assert.equal((await f.storage.inbox('unknown@example.test', 'http://localhost:5173')).length, 0);
    assert.equal((await f.watcher().scan()).pushSent, 0); assert.equal(f.sent.length, 3);
    f.state.activities.push({ ...rawActivity(), comment: 'No mention, @Aliceson or email@alice.example' });
    assert.equal((await f.watcher().scan()).mentionsCreated, 0);
    f.state.activities.push({ ...rawActivity(undefined, null), comment: '@Alice ' + '🌄'.repeat(5000) });
    assert.equal((await f.watcher().scan()).pushSent, 2, 'long comments are excerpted into a bounded encrypted payload');
    assert.ok((await f.storage.inbox('alice@example.test', 'http://localhost:5173')).some(item => item.assetId === null));
  } finally { await rm(f.dir, { recursive: true }); }
});

test('delivery failures retain the inbox and retry after restart; revoked access cancels pending private pushes', async () => {
  const f = await mentionFixture();
  try {
    await f.watcher().scan(); f.status(503);
    f.state.activities.push(rawActivity());
    assert.equal((await f.watcher().scan()).mentionsCreated, 1);
    const [mention] = await f.storage.inbox('alice@example.test', 'http://localhost:5173');
    assert.ok((await f.storage.deliveries(mention.id)).every(item => item.state === 'pending'));
    assert.equal((await f.watcher().scan()).pushSent, 0); assert.equal(f.sent.length, 2);
    f.storage.due(); f.status(201);
    assert.equal((await f.watcher().scan()).pushSent, 2); assert.equal(f.sent.length, 4);
    assert.equal((await f.storage.inbox('alice@example.test', 'http://localhost:5173')).length, 1);
    f.status(503); f.state.activities.push(rawActivity()); await f.watcher().scan();
    f.storage.due(); const before = f.sent.length;
    f.state.member = false;
    await f.watcher().scan();
    assert.equal(f.sent.length, before, 'revoked membership never sends a retry');
    assert.equal((await f.storage.pendingMentions(f.config.url, 'http://localhost:5173')).length, 0);
  } finally { await rm(f.dir, { recursive: true }); }
});

test('activity checkpoint, mention and device jobs roll back together when a transaction fails', async () => {
  const f = await mentionFixture();
  try {
    await f.watcher().scan(); const activity = rawActivity(); f.state.activities.push(activity);
    f.storage.failCommit(true);
    assert.equal((await f.watcher().scan()).failed, 1);
    assert.equal(await f.storage.activity(f.config.url, ids.album, activity.id), undefined);
    assert.equal((await f.storage.inbox('alice@example.test', 'http://localhost:5173')).length, 0);
    assert.equal(f.sent.length, 0);
    f.storage.failCommit(false);
    assert.equal((await f.watcher().scan()).mentionsCreated, 1);
    assert.equal(f.sent.length, 2);
  } finally { await rm(f.dir, { recursive: true }); }
});

function setup() {
  const config = parseConfig({ url: 'http://127.0.0.1:2283', apiKey: fixtureKey, users: [{ email: 'alice@example.test', immichUserId: ids.alice }] });
  const state = { albums: [rawAlbum(), rawAlbum(ids.secondAlbum)], activities: [rawActivity(ids.albumComment, null), rawActivity(ids.photoComment)],
    calls: [] as URL[], member: true, assetPresent: true, failedAlbum: '', unavailable: false };
  const api = new ImmichClient({ ...config, apiKey: fixtureKey }, async (url, key) => {
    assert.equal(key, fixtureKey); state.calls.push(url);
    if (state.unavailable) throw new Error('offline');
    const albumId = url.searchParams.get('albumId');
    if (state.failedAlbum === albumId) return Response.json({}, { status: 503 });
    if (url.pathname === '/api/albums') return Response.json(url.searchParams.has('assetId') && !state.assetPresent ? [] : state.albums);
    if (url.pathname.startsWith('/api/albums/')) {
      const album = rawAlbum(url.pathname.split('/').pop()!);
      return Response.json({ ...album, albumUsers: state.member ? album.albumUsers : album.albumUsers.slice(0, 1) });
    }
    if (url.pathname === '/api/activities/statistics') return Response.json({ comments: state.activities.length, likes: 10 });
    if (url.pathname === '/api/activities') return Response.json(state.activities);
    return new Response(new Uint8Array([0xff, 0xd8, 0xff]), { headers: { 'Content-Type': 'image/jpeg' } });
  });
  return { config, state, api };
}
async function directory() { return mkdtemp(join(tmpdir(), 'immich-stage5-')); }

test('v3 SDK adapter reads owners from album users and fetches album plus asset comments in one request', async () => {
  const f = setup();
  const albums = await f.api.albums();
  assert.equal(f.state.calls[0].search, '?isShared=true');
  assert.deepEqual(albums[0].participants.map(user => [user.id, user.role]), [[ids.owner, 'owner'], [ids.alice, 'viewer']]);
  await f.api.album(ids.album);
  assert.equal(f.state.calls[1].pathname, `/api/albums/${ids.album}`);
  assert.equal(f.state.calls[1].search, '');
  const activities = await f.api.activities(ids.album);
  assert.equal(activities[0].assetId, null); assert.equal(activities[1].assetId, ids.asset);
  assert.equal(f.state.calls[2].searchParams.get('type'), 'comment');
  assert.equal(f.state.calls[2].searchParams.has('level'), false);
  assert.equal(f.state.calls[2].searchParams.has('assetId'), false);
  const linkOnly = { ...rawAlbum(), albumUsers: rawAlbum().albumUsers.slice(0, 1), hasSharedLink: true };
  assert.equal(watchedAlbums([parseAlbum(linkOnly), parseAlbum({ ...rawAlbum(), isActivityEnabled: false }), ...albums], f.config).length, 2);
  assert.equal(watchedAlbums(albums, { albumIds: [ids.album] }).length, 1);
  assert.equal(parseAlbum(linkOnly).hasSharedLink, true);
  assert.throws(() => parseAlbum({ ...rawAlbum(), albumUsers: [] }), /Invalid Immich album owner/);
  assert.equal(parseAlbum(rawAlbum()).thumbnailAssetId, ids.asset);
  assert.equal(parseAlbum({ ...rawAlbum(), albumThumbnailAssetId: null }).thumbnailAssetId, null);
  assert.deepEqual(parseActivities([{ type: 'like' } as ActivityResponseDto]), []);
  assert.throws(() => parseActivities([{ ...rawActivity(), id: 'bad' } as ActivityResponseDto]));
});

test('unfiltered v3 album browsing includes private and shared albums in one request', async () => {
  const config = setup().config;
  const mine = rawAlbum(ids.secondAlbum);
  const [owner, viewer] = mine.albumUsers;
  mine.albumUsers = [{ ...owner, user: viewer.user }, { ...viewer, user: owner.user }];
  const privateAlbum = { ...mine, id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', shared: false, albumUsers: mine.albumUsers.slice(0, 1) };
  const calls: string[] = [];
  const api = new ImmichClient({ url: config.url, apiKey: fixtureKey }, async url => {
    calls.push(url.search);
    return Response.json([rawAlbum(), mine, privateAlbum]);
  });
  const albums = await accessibleAlbums({ ...config, albumIds: [] }, api, 'alice@example.test');
  assert.deepEqual(calls, ['']);
  assert.equal(albums.length, 3);
  assert.equal(albums.filter(album => album.id === ids.secondAlbum).length, 1);
  assert.ok(albums.some(album => !album.shared));
  assert.equal(watchedAlbums(albums, config).length, 2, 'private albums are visible but stay outside mention polling');
});

test('first scan baselines each album, restarts deduplicate, new comments are recorded exactly once without mentions or deliveries', async () => {
  const dir = await directory(); const f = setup(); const storage = new ImmichStorage(dir);
  try {
    const first = await new CommentWatcher(f.config, f.api, storage).scan();
    assert.equal(first.baselined, 4); assert.equal(first.newActivities, 0);
    assert.equal(f.state.calls.length, 3, 'one discovery plus one request per album; no per-photo requests');
    const restart = new ImmichStorage(dir);
    assert.equal((await new CommentWatcher(f.config, f.api, restart).scan()).newActivities, 0);
    f.state.activities.push(rawActivity());
    f.state.albums = [rawAlbum()];
    const watcher = new CommentWatcher(f.config, f.api, restart);
    assert.equal((await watcher.scan()).newActivities, 1);
    assert.equal((await watcher.scan()).newActivities, 0);
    const records = await restart.activities(f.config.url, ids.album);
    assert.equal(records.filter(item => item.baseline).length, 2);
    assert.equal(records.filter(item => !item.baseline).length, 1);
    assert.equal((await restart.inbox('alice@example.test', 'http://localhost:5173')).length, 0);
    const db = new DatabaseSync(join(dir, 'immich-notify.sqlite'));
    assert.equal(db.prepare('SELECT count(*) AS count FROM deliveries').get()!.count, 0);
    db.close();
    assert.ok(await restart.activity(f.config.url, ids.album, ids.photoComment));
    assert.ok(await restart.activity(f.config.url, ids.secondAlbum, ids.photoComment), 'same asset/activity identifier retains album-specific identity');
  } finally { await rm(dir, { recursive: true }); }
});

test('count checks skip unchanged responses but full reconciliation detects same-count replacements', async () => {
  const dir = await directory(); const f = setup(); const storage = new ImmichStorage(dir);
  const config = f.config;
  f.state.albums = [rawAlbum()];
  try {
    const watcher = new CommentWatcher(config, f.api, storage);
    await watcher.scan(); f.state.calls = [];
    f.state.activities[1] = rawActivity();
    assert.equal((await watcher.scan()).skipped, 1);
    assert.equal(f.state.calls.some(url => url.pathname === '/api/activities'), false);
    await storage.recordScan(config.url, ids.album, [parseActivities([rawActivity(ids.albumComment, null), rawActivity(ids.photoComment)] as ActivityResponseDto[])[0], parseActivities([rawActivity(ids.photoComment)] as ActivityResponseDto[])[0]], Date.now() - 3601_000);
    assert.equal((await watcher.scan()).newActivities, 1);
    assert.equal(await storage.activity(config.url, ids.album, ids.photoComment), undefined);
    f.state.activities.push(rawActivity());
    assert.equal((await watcher.scan()).newActivities, 1, 'count change fetches immediately');
  } finally { await rm(dir, { recursive: true }); }
});

test('outages preserve successful checkpoints, failed first scans do not establish a baseline, and disappearing albums rebaseline', async () => {
  const dir = await directory(); const f = setup(); const storage = new ImmichStorage(dir);
  try {
    f.state.failedAlbum = ids.album;
    assert.equal((await new CommentWatcher(f.config, f.api, storage).scan()).failed, 1);
    assert.equal((await storage.state(f.config.url, ids.album))!.scannedAt, null);
    f.state.failedAlbum = ''; const watcher = new CommentWatcher(f.config, f.api, storage);
    assert.equal((await watcher.scan()).baselined, 2);
    const before = (await storage.state(f.config.url, ids.album))!.scannedAt;
    f.state.unavailable = true; await assert.rejects(watcher.scan());
    assert.equal((await storage.state(f.config.url, ids.album))!.scannedAt, before);
    f.state.unavailable = false; f.state.albums = []; await watcher.scan();
    assert.equal(await storage.state(f.config.url, ids.album), undefined);
    f.state.albums = [rawAlbum()]; f.state.activities.push(rawActivity());
    const result = await watcher.scan(); assert.equal(result.baselined, 1); assert.equal(result.newActivities, 0);
  } finally { await rm(dir, { recursive: true }); }
});

test('live authorization rejects foreign users, removed membership, removed photos, deleted comments and upstream failure', async () => {
  const dir = await directory(); const f = setup(); const storage = new ImmichStorage(dir);
  try {
    await new CommentWatcher(f.config, f.api, storage).scan();
    const access = () => authorizedActivity(f.config, f.api, storage, 'alice@example.test', ids.album, ids.photoComment);
    assert.equal((await access()).activity.assetId, ids.asset);
    const before = f.state.calls.length;
    await assert.rejects(authorizedActivity(f.config, f.api, storage, 'Other', ids.album, ids.photoComment), ImmichNotFound);
    assert.equal(f.state.calls.length, before, 'unmapped identity never probes upstream');
    f.state.member = false; await assert.rejects(access(), ImmichNotFound);
    f.state.member = true; f.state.assetPresent = false; await assert.rejects(access(), ImmichNotFound);
    f.state.assetPresent = true; f.state.activities = []; await assert.rejects(access(), ImmichNotFound);
    f.state.unavailable = true; await assert.rejects(access());
    assert.deepEqual(await accessibleAlbums(f.config, f.api, 'Other'), []);
  } finally { await rm(dir, { recursive: true }); }
});

test('durable lease prevents concurrent workers and recovers after a crashed owner expires', async () => {
  const dir = await directory(); const storage = new ImmichStorage(dir); const other = new ImmichStorage(dir);
  try {
    assert.equal(await storage.lease('source', 'first', 100), true);
    assert.equal(await other.lease('source', 'second', 101), false);
    assert.equal(await other.lease('source', 'second', 60_100), true);
    await storage.release('source', 'first');
    assert.equal(await storage.lease('source', 'third', 60_101), false);
    await other.release('source', 'second');
    assert.equal(await storage.lease('source', 'third', 60_102), true);
  } finally { await rm(dir, { recursive: true }); }
});

test('LAN transport rejects public destinations and malformed configuration before making a connection', async () => {
  for (const ip of ['127.0.0.1', '10.0.0.2', '172.16.0.2', '192.168.1.1', '::1', 'fd00::1', '::ffff:127.0.0.1']) assert.equal(privateAddress(ip), true, ip);
  for (const ip of ['8.8.8.8', '169.254.169.254', '172.32.0.1', '100.64.0.1', '2001:4860:4860::8888']) assert.equal(privateAddress(ip), false, ip);
  await assert.rejects(lanGet(new URL('http://8.8.8.8/api/albums'), 'unused', 1000));
  assert.throws(() => parseConfig({ ...setup().config, url: 'https://user:password@example.com' }));
  assert.throws(() => parseConfig({ ...setup().config, intervalSeconds: 0 }));
  assert.throws(() => parseConfig({ ...setup().config, users: [{ email: 'x', immichUserId: 'bad' }] }));
});

test('fresh schema is created transactionally and unsupported schemas are rejected without modification', async () => {
  const dir = await directory();
  try {
    const storage = new ImmichStorage(dir);
    assert.deepEqual(await storage.inbox('account@example.org', 'http://localhost:5173'), []);
    const db = new DatabaseSync(join(dir, 'immich-notify.sqlite'));
    assert.equal(db.prepare('PRAGMA user_version').get()!.user_version, 3);
    assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name='legacy_subscription_imports'").get(), undefined);
    db.exec('PRAGMA user_version=2');
    db.close();
    await assert.rejects(storage.inbox('account@example.org', 'http://localhost:5173'), /Unsupported database schema/);
    const unchanged = new DatabaseSync(join(dir, 'immich-notify.sqlite'));
    assert.equal(unchanged.prepare('PRAGMA user_version').get()!.user_version, 2);
    unchanged.close();
  } finally { await rm(dir, { recursive: true }); }
});

test('polling defaults use five-minute count checks and hourly reconciliation, with one shared connection', () => {
  const config = setup().config;
  assert.equal(config.intervalSeconds, 300);
  assert.equal(config.fullScanSeconds, 3600);
  assert.ok(!('pollingMode' in config));
  assert.ok(!('apiVersion' in config));
  assert.equal(parseConfig({ ...config, url: 'https://immich.example.test' }).url, 'https://immich.example.test/api/');
});

test('SDK clients keep connection options isolated and accept extra response fields without exact server-version checks', async () => {
  const config = setup().config;
  const first = new ImmichClient({ ...config, apiKey: fixtureKey }, async (url, key) => {
    assert.equal(url.origin, 'http://127.0.0.1:2283'); assert.equal(key, fixtureKey);
    return Response.json([{ ...rawAlbum(), futureField: true }]);
  });
  const second = new ImmichClient({ ...config, url: 'http://127.0.0.1:2284/api/', apiKey: 'second-fixture-key' }, async (url, key) => {
    assert.equal(url.origin, 'http://127.0.0.1:2284'); assert.equal(key, 'second-fixture-key');
    return Response.json([rawAlbum()]);
  });
  const results = await Promise.all([first.albums(), second.albums(), first.albums()]);
  assert.ok(results.every(albums => albums[0].id === ids.album));
});


test('Immich connection comes only from server env; JSON contains only user mappings', async () => {
  const dir = await directory();
  try {
    const environment = { PUSH_DATA_DIR: dir };
    assert.equal(await immichConfig(environment), null);
    const envConnection = { ...environment, IMMICH_URL: 'https://immich.example.test', IMMICH_API_KEY: 'env-fixture-key' };
    const noMappings = await immichConfig(envConnection);
    assert.equal(noMappings!.url, 'https://immich.example.test/api/');
    assert.deepEqual(noMappings!.users, []);
    await writeFile(join(dir, 'immich-config.json'), JSON.stringify({ url: 'http://old.invalid', apiKey: 'old-json-key', users: setup().config.users, intervalSeconds: 600, fullScanSeconds: 7200 }));
    assert.equal(await immichConfig(environment), null);
    assert.equal((await immichConfig({ ...environment, IMMICH_URL: 'https://immich.example.test' }))!.users[0].apiKey, undefined, 'global env keys are not used');
    assert.equal((await immichConfig(envConnection))!.intervalSeconds, 300, 'legacy JSON polling values are ignored');
    const config = (await immichConfig({ ...envConnection, IMMICH_POLL_INTERVAL_SECONDS: '30', IMMICH_FULL_SCAN_INTERVAL_SECONDS: '7200' }))!;
    assert.equal(config.url, 'https://immich.example.test/api/');
    assert.equal(config.users[0].apiKey, undefined);
    assert.equal(config.intervalSeconds, 30);
    assert.equal(config.fullScanSeconds, 7200);
    assert.deepEqual(config.users.map(({ email, immichUserId }) => ({ email, immichUserId })), setup().config.users);
  } finally { await rm(dir, { recursive: true }); }
});
