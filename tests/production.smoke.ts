import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { createImmichFixture, fixtureKey, ownerFixtureKey, ids, rawActivity } from './fixtures/immich';
import { PushService } from '../src/lib/server/push/PushService';
import { parseConfig } from '../src/lib/server/immich/config';
import { ImmichClient } from '../src/lib/server/immich/client';
import { ImmichStorage } from '../src/lib/server/immich/storage';
import { CommentWatcher } from '../src/lib/server/immich/watcher';
import { lanGet } from '../src/lib/server/immich/transport';
import { ImmichSettingsStore } from '../src/lib/server/immich/settings';
import { CredentialStore } from '../src/lib/server/immich/credentials';
import { TestPushStorage as PushStorage } from './fixtures/push-storage';
import { localEmail } from './fixtures/identity';

async function start(directory: string, enabled: boolean, environment: NodeJS.ProcessEnv = {}, requestedPort = 0) {
  const listener = createServer();
  await new Promise<void>((resolve) => listener.listen(requestedPort, '127.0.0.1', resolve));
  const port = (listener.address() as { port: number }).port;
  await new Promise<void>((resolve) => listener.close(() => resolve()));
  try { await readFile(join(directory, 'immich-config.json')); }
  catch { await writeFile(join(directory, 'immich-config.json'), JSON.stringify({ users: [{ email: localEmail(), immichUserId: null }, { email: localEmail('bob'), immichUserId: null }, { email: localEmail('third'), immichUserId: null }] })); }
  const child = spawn(process.execPath, ['build'], {
    env: { ...process.env, IMMICH_URL: '', IMMICH_API_KEY: '', IMMICH_POLLING_ENABLED: 'false', APP_ADMIN_EMAILS: localEmail(), IMMICH_CONFIG_FILE: join(directory, 'immich-config.json'), ...environment, PUSH_DATA_DIR: directory, HOST: '127.0.0.1', PORT: String(port), LOCAL_PUSH_TEST: enabled ? 'true' : 'false' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let logs = '';
  const origin = await new Promise<string>((resolve, reject) => {
    const timeout = setTimeout(() => { child.kill(); reject(new Error('Production server startup timed out')); }, 10_000);
    child.stdout.on('data', (chunk) => {
      logs += chunk.toString();
      const match = logs.match(/Listening on (http:\/\/[^\s]+)/);
      if (match) { clearTimeout(timeout); resolve(match[1]); }
    });
    child.stderr.on('data', (chunk) => { logs += chunk.toString(); });
    child.once('error', (error) => { clearTimeout(timeout); reject(error); });
    child.once('exit', (code) => { clearTimeout(timeout); reject(new Error(`Production server exited (${code}): ${logs}`)); });
  });
  return { child, origin, logs: () => logs };
}

async function stop(child: ChildProcess) {
  if (child.exitCode !== null) return;
  await new Promise<void>((resolve) => { child.once('exit', () => resolve()); child.kill('SIGTERM'); });
}

test('production HTTP routes enforce local access, browser ownership, CSRF and persistence', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'immich-http-'));
  const children: ChildProcess[] = [];
  let immich: Awaited<ReturnType<typeof createImmichFixture>> | undefined;
  try {
    execFileSync(process.execPath, ['scripts/setup-push.mjs'], { env: { ...process.env, PUSH_DATA_DIR: directory, VAPID_SUBJECT: 'mailto:tests@example.test' } });
    const disabled = await start(directory, false); children.push(disabled.child);
    assert.equal((await fetch(disabled.origin)).status, 403);
    await stop(disabled.child);
    let server = await start(directory, true); children.push(server.child);
    const origin = server.origin;
    assert.equal((await fetch(origin)).status, 200);
    for (const path of ['/push/test', '/mentions/test', '/samples/mountain.jpg']) assert.equal((await fetch(origin + path)).status, 404, 'sample pages were removed');
    const localPage = await (await fetch(origin)).text();
    assert.ok(localPage.includes('Local test user'));
    for (const email of [localEmail(), localEmail('bob'), localEmail('third')]) assert.ok(localPage.includes(`<option value="${email}"`));
    assert.equal((await fetch(origin + '/service-worker.js')).status, 200);
    const foreignHostStatus = await new Promise<number | undefined>((resolve, reject) => {
      const req = request(origin, { headers: { Host: 'example.com' } }, (response) => {
        response.resume(); resolve(response.statusCode);
      });
      req.on('error', reject); req.end();
    });
    assert.equal(foreignHostStatus, 403);
    const first = await fetch(origin + '/api/push/subscriptions');
    const cookie = first.headers.get('set-cookie')!.split(';')[0];
    const initial = await first.json();
    assert.equal(initial.saved, false);
    const id = cookie.split('=')[1];
    const browserOrigin = 'http://localhost:3000';
    const storage = new PushStorage(directory);
    const inboxItem = await storage.createMention(localEmail(), browserOrigin, {
      author: 'Bob', comment: '@Alice persisted and private', album: 'Local stage 4'
    });
    const mine = { Cookie: cookie };
    const other = { Cookie: cookie + '; local-test-user=bob%40example.test' };
    assert.equal((await fetch(origin + `/mentions/${inboxItem.id}`, { headers: mine })).status, 200);
    assert.equal((await fetch(origin + `/api/mentions/${inboxItem.id}/thumbnail`, { headers: mine })).status, 404, 'old synthetic records have no sample image');
    for (const path of [`/mentions/${inboxItem.id}`, `/api/mentions/${inboxItem.id}/thumbnail`]) {
      assert.equal((await fetch(origin + path, { headers: other })).status, 404, 'foreign mention and thumbnail are private');
    }
    const foreignInbox = await (await fetch(origin + '/api/mentions', { headers: other })).json();
    assert.deepEqual(foreignInbox.mentions, []);
    for (const [path, method] of [[`/api/mentions/${inboxItem.id}`, 'PATCH']]) {
      assert.equal((await fetch(origin + path, { method, headers: { ...other, Origin: browserOrigin } })).status, 404);
      assert.equal((await fetch(origin + path, { method, headers: { ...mine, Origin: 'https://evil.test' } })).status, 403);
    }
    assert.equal((await fetch(origin + `/api/mentions/${inboxItem.id}`, { method: 'PATCH', headers: { ...mine, Origin: browserOrigin } })).status, 200);
    const localSwitch = (user: string, requestOrigin = browserOrigin) => fetch(origin + '/api/local/identity', {
      method: 'POST', headers: { ...mine, Origin: requestOrigin, 'Content-Type': 'application/json' }, body: JSON.stringify({ user })
    });
    assert.equal((await localSwitch(localEmail('bob'), 'https://evil.test')).status, 403);
    assert.equal((await localSwitch('arbitrary-user')).status, 400);
    assert.equal((await localSwitch('unknown')).status, 400, 'unknown fixture cannot be selected');
    assert.equal((await localSwitch(localEmail('bob'))).status, 200);

    const key = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ format: 'jwk' });
    const subscription = {
      endpoint: 'https://fcm.googleapis.com/fcm/send/http-smoke-only', expirationTime: null,
      keys: {
        p256dh: Buffer.concat([Buffer.from([4]), Buffer.from(key.x!, 'base64url'), Buffer.from(key.y!, 'base64url')]).toString('base64url'),
        auth: randomBytes(16).toString('base64url')
      }
    };
    const browserHeaders = { Cookie: cookie, Origin: browserOrigin, 'Content-Type': 'application/json' };
    const post = (body: unknown, headers = browserHeaders) => fetch(origin + '/api/push/subscriptions', { method: 'POST', headers, body: JSON.stringify(body) });
    assert.equal((await post(subscription, { ...browserHeaders, Origin: 'https://evil.test' })).status, 403);
    const invalid = await post({ ...subscription, endpoint: 'https://127.0.0.1/private' });
    assert.equal(invalid.status, 400, await invalid.text());
    const saved = await post(subscription);
    assert.equal(saved.status, 200);
    assert.deepEqual(await saved.json(), { saved: true });
    const status = await (await fetch(origin + '/api/push/subscriptions', { headers: { Cookie: cookie } })).json();
    assert.equal(status.saved, true);
    assert.equal('cliToken' in status, false);
    const devicesPage = await (await fetch(origin + '/devices', { headers: mine })).text();
    assert.ok(devicesPage.includes('This browser'));
    assert.ok(!devicesPage.includes(subscription.endpoint), 'device view never exposes push endpoints');
    const bobDevices = await (await fetch(origin + '/devices', { headers: other })).text();
    assert.ok(!bobDevices.includes(id.slice(0, 8)), 'other users cannot list this device');
    const removeDevice = (headers: HeadersInit) => fetch(origin + `/api/push/devices/${id}`, { method: 'DELETE', headers });
    assert.equal((await removeDevice({ ...other, Origin: browserOrigin })).status, 404);
    assert.equal((await removeDevice({ ...mine, Origin: 'https://evil.test' })).status, 403);
    const removedDevice = { id: 'old-phone', owner: localEmail(), origin: browserOrigin,
      subscription: { ...subscription, endpoint: subscription.endpoint + '-old' }, savedAt: new Date().toISOString() };
    await storage.save(removedDevice);
    const removalMention = await storage.createMention(localEmail(), browserOrigin, { author: 'Bob', comment: 'Removal check', album: 'Devices' });
    assert.equal((await fetch(origin + '/api/push/devices/old-phone', { method: 'DELETE', headers: { ...mine, Origin: browserOrigin } })).status, 200);
    assert.equal(await storage.get('old-phone', browserOrigin), undefined);
    assert.equal((await storage.deliveries(removalMention.id)).find(item => item.deviceId === 'old-phone')?.state, 'expired');

    const stranger = await (await fetch(origin + '/api/push/subscriptions')).json();
    assert.equal(stranger.saved, false);
    assert.equal('cliToken' in stranger, false);
    assert.equal((await fetch(origin + '/api/push/test', { method: 'POST', headers: { Origin: browserOrigin } })).status, 404);
    assert.equal((await fetch(origin + `/api/mentions/${inboxItem.id}/retry`, { method: 'POST', headers: { ...mine, Origin: browserOrigin } })).status, 404);
    // All upstream calls below target a temporary loopback fixture, never a real Immich server.
    assert.equal((await fetch(origin + '/config', { headers: mine })).status, 200);
    const mappingStore = new ImmichSettingsStore(join(directory, 'immich-config.json'));
    assert.ok((await mappingStore.read()).users.some(user => user.email === localEmail()), 'website sign-in automatically registers JSON identity');
    assert.equal((await mappingStore.read()).users.find(user => user.email === localEmail())!.email, 'alice@example.test');
    await fetch(origin + '/config', { headers: other });
    assert.ok((await mappingStore.read()).users.some(user => user.email === localEmail('bob')));
    const mapUser = (immichUserId: string | null, headers: HeadersInit = { ...mine, Origin: browserOrigin }, email?: string) => fetch(origin + '/api/immich/mappings', {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ immichUserId, ...(email ? { email } : {}) })
    });
    assert.equal((await mapUser(ids.alice, { ...mine, Origin: 'https://evil.test' })).status, 403);
    assert.equal((await mapUser('invalid')).status, 400);
    assert.equal((await mapUser(ids.alice, { ...other, Origin: browserOrigin }, localEmail())).status, 403, 'non-admin cannot change another user');
    assert.equal((await mapUser(ids.bob, { ...other, Origin: browserOrigin })).status, 403, 'local self-service must verify ownership too');
    assert.equal((await mapUser(ids.alice, undefined, localEmail('bob'))).status, 200, 'admin can approve a mapping');
    assert.equal((await mapUser(ids.alice)).status, 200);
    const aliasRequest = (headers: HeadersInit, aliases: string[]) => fetch(origin + '/api/immich/mappings', {
      method: 'POST', headers: { ...headers, Origin: browserOrigin, 'Content-Type': 'application/json' }, body: JSON.stringify({ immichUserId: ids.alice, aliases })
    });
    assert.equal((await aliasRequest(other, ['Bob'])).status, 200, 'regular users can set their own mention names');
    assert.deepEqual((await mappingStore.read()).users.find(user => user.email === localEmail('bob'))!.aliases, ['Bob']);
    assert.equal((await fetch(origin + '/api/immich/mappings', {
      method: 'POST', headers: { ...other, Origin: browserOrigin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: localEmail(), immichUserId: ids.alice, aliases: ['taken'] })
    })).status, 403, 'regular users cannot change another identity’s mention names');
    assert.equal((await aliasRequest(mine, ['@invalid'])).status, 400);
    assert.equal((await aliasRequest(mine, ['Alice'])).status, 200);
    assert.deepEqual((await mappingStore.read()).users.find(user => user.email === localEmail())!.aliases, ['Alice']);
    const savedNamesPage = await (await fetch(origin + '/config', { headers: mine })).text();
    assert.ok(!savedNamesPage.includes('placeholder="Alice"'));
    assert.ok(savedNamesPage.includes('value="Alice"'));
    const ownNamesPage = await (await fetch(origin + '/config', { headers: other })).text();
    assert.ok(ownNamesPage.includes('value="Bob"'), 'regular form shows its saved names');
    assert.ok(ownNamesPage.includes('Mention aliases (without @)'));
    assert.equal((await fetch(origin + '/api/immich/mappings', {
      method: 'POST', headers: { ...mine, Origin: browserOrigin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: localEmail('bob'), immichUserId: ids.bob, aliases: ['ALICE'] })
    })).status, 400, 'aliases cannot identify two different users');
    assert.equal((await mapUser(ids.owner, undefined, localEmail('bob'))).status, 200, 'admin can set another user mapping');
    const adminMappings = await (await fetch(origin + '/admin', { headers: mine })).text();
    const regularMappings = await (await fetch(origin + '/config', { headers: other })).text();
    assert.ok(adminMappings.includes('User mappings'));
    assert.equal((await fetch(origin + '/admin', { headers: other })).status, 403, 'admin route rejects regular users');
    const personalConfig = await (await fetch(origin + '/config', { headers: mine })).text();
    assert.ok(!personalConfig.includes('User mappings'), 'admin personal config excludes other user mappings');
    assert.ok(!personalConfig.includes('value="Bob"'), 'config excludes other users’ forms');
    const legacyConfig = await fetch(origin + '/immich', { headers: mine, redirect: 'manual' });
    assert.equal(legacyConfig.status, 308);
    assert.equal(legacyConfig.headers.get('location'), '/config');
    assert.ok(!regularMappings.includes('User mappings'));
    assert.ok(!regularMappings.includes('Shared album activity'));
    assert.ok(adminMappings.includes('alice@example.test'));
    assert.ok(regularMappings.includes('bob@example.test'));
    assert.ok(regularMappings.includes('Local test user'));
    assert.ok(!regularMappings.includes('User mappings'), 'non-admin page does not list other accounts');
    assert.equal((await mapUser(null, undefined, localEmail('bob'))).status, 200);
    assert.equal((await mappingStore.read()).users.find(user => user.email === localEmail('bob'))!.immichUserId, null);
    assert.equal((await mapUser(ids.alice, undefined, 'unregistered@example.test')).status, 404);

    immich = await createImmichFixture();
    const immichSettings = parseConfig({ url: immich.url, apiKey: fixtureKey, users: [
      { email: localEmail(), immichUserId: ids.alice, aliases: ['alice'] },
      { email: localEmail('bob'), immichUserId: ids.bob, aliases: ['bob'] }
    ] });
    const { url: fixtureUrl, users: fixtureUsers } = immichSettings;
    const settingsOnly = { users: fixtureUsers };
    await writeFile(join(directory, 'immich-config.json'), JSON.stringify(settingsOnly), { mode: 0o600 });
    const immichEnvironment = { IMMICH_URL: fixtureUrl };
    const credentialStore = new CredentialStore(join(directory, 'immich-credentials.json'));
    await credentialStore.set(localEmail(), { apiKey: fixtureKey, immichUserId: ids.alice });
    await credentialStore.set(localEmail('bob'), { apiKey: fixtureKey, immichUserId: ids.owner });
    await stop(server.child);
    server = await start(directory, true, immichEnvironment, Number(new URL(origin).port)); children.push(server.child);
    const watcher = new CommentWatcher(immichSettings, new ImmichClient({ ...immichSettings, apiKey: fixtureKey }), new ImmichStorage(directory));
    const baseline = await watcher.scan();
    assert.equal(baseline.baselined, 3);
    assert.equal(baseline.newActivities, 0);
    const activityPage = `/immich/${ids.album}/${ids.photoComment}`;
    const thumbnailPath = `/api/immich/${ids.album}/${ids.photoComment}/thumbnail`;
    const inspect = await (await fetch(origin + '/config', { headers: mine })).text();
    assert.ok(inspect.includes('Local shared mountains'));
    assert.ok(inspect.includes('Private album'), 'owned private albums appear alongside shared albums');
    assert.ok(inspect.includes(`href="${new URL(immich.url).origin}/albums/${ids.album}"`), 'album titles open Immich');
    const coverPath = `/api/immich/${ids.album}/thumbnail`;
    const cover = await fetch(origin + coverPath, { headers: mine });
    assert.equal(cover.status, 200);
    assert.match(cover.headers.get('content-type')!, /image\/jpeg/);
    const privateAlbum = immich.state.albums.find(album => album.albumName === 'Private album')!;
    assert.equal((await fetch(origin + `/api/immich/${privateAlbum.id}/thumbnail`, { headers: mine })).status, 200, 'private album covers are available to their owner');
    assert.equal((await fetch(origin + `/api/immich/${privateAlbum.id}/thumbnail`, { headers: other })).status, 404, 'another account cannot retrieve a private cover');
    assert.equal((await fetch(origin + '/api/immich/invalid/thumbnail', { headers: mine })).status, 404);

    assert.ok(!inspect.includes(fixtureKey), 'configuration secrets never enter page data');
    assert.ok(!inspect.includes('Link only'), 'anonymous link-only albums are excluded');
    // Regular users browse through their own key, independently of admin status.
    assert.equal((await mapUser(ids.owner, undefined, localEmail('bob'))).status, 200);
    const callsBeforeRegularView = immich.state.calls.length;
    const regularView = await (await fetch(origin + '/config', { headers: other })).text();
    assert.ok(regularView.includes('Local shared mountains'));
    assert.ok(regularView.includes('Your own shared albums'));
    assert.ok(!regularView.includes('Private album'), 'another account’s owned private album is excluded');
    assert.ok(immich.state.calls.length > callsBeforeRegularView, 'regular album view uses its own credential');
    const keyRequest = (headers: HeadersInit, body: object) => fetch(origin + '/api/immich/mappings', {
      method: 'POST', headers: { ...headers, Origin: browserOrigin, 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    assert.equal((await keyRequest(mine, { immichUserId: null, apiKey: fixtureKey })).status, 200, 'a verified key fills in the ID automatically');
    for (const [path, permission] of [['/api/users/me', 'user.read'], ['/api/activities/statistics', 'activity.statistics']]) {
      immich.state.deniedPath = path;
      const denied = await keyRequest(mine, { immichUserId: ids.alice, apiKey: fixtureKey });
      assert.equal(denied.status, 400);
      assert.ok((await denied.json()).message.includes(permission), 'validation names the permission required by the failed request');
      assert.equal((await credentialStore.read())[localEmail()].apiKey, fixtureKey, 'failed validation preserves the saved key');
    }
    assert.match(server.logs(), /Immich API key validation failed/);
    assert.match(server.logs(), /Upstream HTTP 403/);
    assert.ok(!server.logs().includes(fixtureKey), 'key validation logs never include the submitted API key');
    immich.state.deniedPath = '';
    assert.equal((await keyRequest(mine, { immichUserId: ids.owner, apiKey: fixtureKey })).status, 400, 'mismatched key owner is rejected');
    assert.equal((await keyRequest(other, { email: localEmail(), immichUserId: ids.alice, removeApiKey: true })).status, 403);
    assert.equal((await keyRequest(other, { immichUserId: ids.owner, apiKey: ownerFixtureKey })).status, 200, 'regular users can enroll their own key');
    assert.equal((await credentialStore.read())[localEmail('bob')].apiKey, ownerFixtureKey);
    const keysPage = await (await fetch(origin + '/config', { headers: mine })).text();
    assert.ok(!keysPage.includes(fixtureKey)); assert.ok(!keysPage.includes(ownerFixtureKey));
    assert.ok(keysPage.includes('A key is saved.'));
    // A real fixture comment goes through matching, durable jobs and encrypted
    // delivery, with only the provider fetch replaced (never external traffic).
    immichSettings.users[1].immichUserId = ids.owner;
    const mentionStorage = new ImmichStorage(directory);
    let pushes = 0;
    const push = new PushService(mentionStorage, async (_url, init) => {
      pushes++; assert.equal(new Headers(init?.headers).get('content-encoding'), 'aes128gcm');
      return new Response(null, { status: 201 });
    });
    immich.state.comments.get(ids.album)!.push({ ...rawActivity(), comment: '@AlIcE @alice @Bob stage six end-to-end' });
    const deliveryWatcher = new CommentWatcher(immichSettings, new ImmichClient({ ...immichSettings, apiKey: fixtureKey }), mentionStorage, browserOrigin, push);
    assert.equal((await deliveryWatcher.scan()).mentionsCreated, 2);
    assert.ok(pushes > 0);
    const realMention = (await mentionStorage.inbox(localEmail(), browserOrigin)).find(item => item.source)!;
    const regularMention = (await mentionStorage.inbox(localEmail('bob'), browserOrigin)).find(item => item.source)!;
    const realPath = `/mentions/${realMention.id}`;
    const realThumb = `/api/mentions/${realMention.id}/thumbnail`;
    const realPage = await (await fetch(origin + realPath, { headers: mine })).text();
    assert.ok(realPage.includes('stage six end-to-end'));
    assert.ok(realPage.includes('Local shared mountains'));
    assert.ok(realPage.includes('Open in Immich'));
    assert.equal((await fetch(origin + realThumb, { headers: mine })).status, 200);
    assert.equal((await fetch(origin + realPath, { headers: other })).status, 404);
    assert.equal((await fetch(origin + `/mentions/${regularMention.id}`, { headers: other })).status, 200, 'regular members can view their own real inbox mentions');
    assert.equal((await deliveryWatcher.scan()).pushSent, 0);
    assert.equal((await keyRequest(mine, { immichUserId: ids.alice, removeApiKey: true })).status, 200);
    assert.equal((await fetch(origin + realThumb, { headers: mine })).status, 404, 'other users’ keys cannot stand in for a removed key');
    assert.equal((await fetch(origin + coverPath, { headers: mine })).status, 404, 'album covers require the user’s own key');
    assert.equal((await keyRequest(mine, { immichUserId: ids.alice, apiKey: fixtureKey })).status, 200);
    const activityResponse = await fetch(origin + activityPage, { headers: mine });
    assert.equal(activityResponse.status, 200);
    const activityHtml = await activityResponse.text();
    assert.ok(activityHtml.includes('Open in Immich'));
    assert.ok(activityHtml.includes(`href="${new URL(immich.url).origin}/albums/${ids.album}/photos/${ids.asset}"`));
    const albumCommentHtml = await (await fetch(origin + `/immich/${ids.album}/${ids.albumComment}`, { headers: mine })).text();
    assert.ok(albumCommentHtml.includes(`href="${new URL(immich.url).origin}/albums/${ids.album}"`), 'album comments open the album without a photo path');
    const actualThumbnail = await fetch(origin + thumbnailPath, { headers: mine });
    assert.equal(actualThumbnail.status, 200);
    assert.match(actualThumbnail.headers.get('content-type')!, /image\/jpeg/);
    assert.deepEqual([...new Uint8Array(await actualThumbnail.arrayBuffer()).slice(0, 3)], [0xff, 0xd8, 0xff]);
    for (const path of [activityPage, thumbnailPath]) {
      assert.equal((await fetch(origin + path, { headers: other })).status, 200, 'non-admin album members can inspect their own activity');
    }
    const callsBeforeImage = immich.state.calls.length;
    const stableNotificationImage = await fetch(origin + realThumb, { headers: mine });
    assert.equal(stableNotificationImage.status, 200);
    assert.ok((await stableNotificationImage.arrayBuffer()).byteLength <= 1_000_000);
    assert.ok(immich.state.calls.slice(callsBeforeImage).some(call => call.includes('/thumbnail?size=preview')),
      'original notification URLs serve the larger rendition even for older senders/workers');
    const notificationImage = await fetch(origin + realThumb + '?size=notification', { headers: mine });
    assert.equal(notificationImage.status, 200);
    assert.ok((await notificationImage.arrayBuffer()).byteLength <= 1_000_000);
    assert.equal((await fetch(origin + realThumb + '?size=notification', { headers: other })).status, 404);
    // The explicit notification query remains valid for pushes already in flight.
    const previewPath = `${thumbnailPath}?size=preview`;
    assert.equal((await fetch(origin + previewPath, { headers: mine })).status, 200);
    assert.ok(immich.state.calls.some(call => call.includes('size=preview')));
    assert.ok(realPage.includes('thumbnail?size=preview'));
    assert.ok(inspect.includes('Mention aliases'));
    assert.ok(regularView.includes('@alice'), 'all users can discover configured aliases');
    const replyPath = `/api/immich/${ids.album}/${ids.photoComment}/reply`;
    const reply = (path: string, comment: unknown, headers: HeadersInit = mine, requestOrigin = browserOrigin) => fetch(origin + path, {
      method: 'POST', headers: { ...headers, Origin: requestOrigin, 'Content-Type': 'application/json' }, body: JSON.stringify({ comment })
    });
    assert.equal((await reply(replyPath, '@bob hello')).status, 200);
    assert.equal(immich.state.writes.at(-1)!.key, fixtureKey, 'replies use the signed-in user’s key');
    assert.equal(immich.state.writes.at(-1)!.assetId, ids.asset, 'photo replies keep photo context');
    assert.equal((await reply(`/api/immich/${ids.album}/${ids.albumComment}/reply`, '@alice album reply', other)).status, 200);
    assert.equal(immich.state.writes.at(-1)!.key, ownerFixtureKey);
    assert.equal(immich.state.writes.at(-1)!.assetId, undefined, 'album replies omit asset ID');
    const writesBeforeInvalid = immich.state.writes.length;
    for (const comment of ['', '   ', 'x'.repeat(4001), 12, null]) assert.equal((await reply(replyPath, comment)).status, 400);
    assert.equal((await reply(replyPath, 'blocked', mine, 'https://other.invalid')).status, 403);
    assert.equal((await reply(`/api/immich/${ids.album}/00000000-0000-4000-8000-000000000000/reply`, 'missing')).status, 404);
    immich.state.writeDenied = true;
    const writeDenied = await reply(replyPath, 'permission denied');
    assert.equal(writeDenied.status, 403);
    assert.ok((await writeDenied.json()).message.includes('activity.create'));
    immich.state.writeDenied = false;
    assert.equal(immich.state.writes.length, writesBeforeInvalid, 'invalid requests never write upstream');
    immich.state.member = false;
    assert.equal((await reply(replyPath, 'revoked')).status, 404);
    assert.equal((await fetch(origin + previewPath, { headers: mine })).status, 404);
    assert.equal((await fetch(origin + coverPath, { headers: mine })).status, 404, 'album covers recheck membership after revocation');
    for (const path of [realPath, realThumb, realThumb + '?size=notification']) assert.equal((await fetch(origin + path, { headers: mine })).status, 404);
    assert.ok(!(await (await fetch(origin + '/api/mentions', { headers: mine })).json()).mentions.some((item: { id: string }) => item.id === realMention.id), 'revoked private text is absent from inbox responses');
    for (const path of [activityPage, thumbnailPath]) assert.equal((await fetch(origin + path, { headers: mine })).status, 404, 'live revocation takes effect without a worker scan');
    immich.state.member = true; immich.state.assetPresent = false;
    assert.equal((await fetch(origin + thumbnailPath, { headers: mine })).status, 404, 'photo removed from album is denied');
    immich.state.assetPresent = true; immich.state.reachable = false;
    assert.equal((await fetch(origin + activityPage, { headers: mine })).status, 503);
    assert.equal((await fetch(origin + thumbnailPath, { headers: mine })).status, 503);
    assert.equal((await fetch(origin, { headers: mine })).status, 200, 'inbox stays available during upstream outage');
    immich.state.reachable = true; immich.state.keyValid = false;
    assert.equal((await fetch(origin + thumbnailPath, { headers: mine })).status, 404);
    immich.state.keyValid = true;
    // Redirects are rejected rather than forwarding a key to another host.
    await assert.rejects(new ImmichClient({ ...immichSettings, apiKey: fixtureKey }, async () => new Response(null, { status: 302, headers: { Location: 'http://outside.invalid' } })).albums());
    await assert.rejects(lanGet(new URL('albums', immich.url), fixtureKey, 10), /limit/);
    const savedMappings = JSON.parse(await readFile(join(directory, 'immich-config.json'), 'utf8'));
    assert.deepEqual(Object.keys(savedMappings), ['users']);

    await stop(server.child);
    // The origin must remain the same after restart, so rebind its original port.
    const child = spawn(process.execPath, ['build'], {
      env: { ...process.env, ...immichEnvironment, IMMICH_POLLING_ENABLED: 'false', IMMICH_CONFIG_FILE: join(directory, 'immich-config.json'), PUSH_DATA_DIR: directory, HOST: '127.0.0.1', PORT: new URL(origin).port, LOCAL_PUSH_TEST: 'true' },
      stdio: 'ignore'
    });
    children.push(child);
    let restarted: Response | undefined;
    for (let attempt = 0; attempt < 50; attempt++) {
      try { restarted = await fetch(origin + '/api/push/subscriptions', { headers: { Cookie: cookie } }); break; }
      catch { await new Promise((resolve) => setTimeout(resolve, 50)); }
    }
    assert.ok(restarted, 'Restarted server responds');
    const afterRestart = await restarted.json();
    assert.equal(afterRestart.publicKey, initial.publicKey);
    assert.equal(afterRestart.saved, true);
    assert.equal('cliToken' in afterRestart, false);
    const persistedInbox = await (await fetch(origin + '/api/mentions', { headers: mine })).json();
    assert.ok(persistedInbox.mentions.find((item: { id: string; readAt: string | null }) => item.id === inboxItem.id)?.readAt);
    const pendingBeforeSwitch = await storage.createMention(localEmail(), browserOrigin, { author: 'Author', comment: 'Pending before switching', album: 'Fixture' });
    const switched = await localSwitch(localEmail('bob'));
    assert.equal(switched.status, 200);
    assert.ok(switched.headers.get('set-cookie')!.includes('local-push-device='));
    assert.equal(await storage.get(id, browserOrigin), undefined, 'switching removes the previous account enrollment');
    assert.equal((await storage.deliveries(pendingBeforeSwitch.id)).find(job => job.deviceId === id)?.state, 'expired');
    assert.ok((await storage.mention(inboxItem.id, localEmail(), browserOrigin))?.readAt, 'switching keeps inbox history');
    assert.equal((await fetch(origin + '/api/push/test', { method: 'POST', headers: { 'Content-Type': 'application/json' } })).status, 404);
  } finally {
    for (const child of children) await stop(child);
    await immich?.close();
    await rm(directory, { recursive: true });
  }
});

test('SvelteKit polls Immich without a separate worker, reloads settings, and stops cleanly', { timeout: 25_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'immich-integrated-'));
  const fixture = await createImmichFixture();
  let server: Awaited<ReturnType<typeof start>> | undefined;
  try {
    execFileSync(process.execPath, ['scripts/setup-push.mjs'], { env: { ...process.env, PUSH_DATA_DIR: directory, VAPID_SUBJECT: 'mailto:tests@example.test' } });
    const config = parseConfig({ url: fixture.url, users: [{ email: localEmail(), immichUserId: ids.alice, aliases: ['alice'] }] });
    await writeFile(join(directory, 'immich-config.json'), JSON.stringify({ users: config.users }));
    await new CredentialStore(join(directory, 'immich-credentials.json')).set(localEmail(), { apiKey: fixtureKey, immichUserId: ids.alice });
    const storage = new PushStorage(directory);
    await storage.user(localEmail());
    server = await start(directory, true, {
      IMMICH_URL: fixture.url, IMMICH_POLLING_ENABLED: 'true', APP_ORIGIN: 'http://localhost:3000',
      IMMICH_POLL_INTERVAL_SECONDS: '10', IMMICH_FULL_SCAN_INTERVAL_SECONDS: '3600'
    });
    const reports = () => server!.logs().split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line));
    const waitFor = async (predicate: () => boolean) => {
      const deadline = Date.now() + 15_000;
      while (!predicate() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25));
      assert.ok(predicate(), server!.logs());
    };
    await waitFor(() => reports().length >= 1);
    assert.equal(reports()[0].mentionsCreated, 0, 'startup baselines old comments');
    // No CLI process is started: a new comment is picked up by the web process.
    fixture.state.comments.get(ids.album)!.push({ ...rawActivity(), comment: '@newname integrated polling' });
    await writeFile(join(directory, 'immich-config.json'), JSON.stringify({ users: [{ ...config.users[0], aliases: ['newname'] }] }));
    await waitFor(() => reports().some(report => report.mentionsCreated === 1));
    const inbox = await (await fetch(server.origin + '/api/mentions')).json();
    assert.equal(inbox.mentions.length, 1);
    assert.equal(inbox.mentions[0].comment, '@newname integrated polling');
    const stopped = server;
    await stop(stopped.child);
    assert.equal(stopped.child.exitCode, 0, 'shutdown cancels the polling timer');
  } finally {
    if (server) await stop(server.child);
    await fixture.close();
    await rm(directory, { recursive: true });
  }
});

test('local authentication uses configured accounts and admin allowlist, with no default fixture users', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'immich-local-accounts-'));
  let server: Awaited<ReturnType<typeof start>> | undefined;
  try {
    const path = join(directory, 'immich-config.json');
    await writeFile(path, JSON.stringify({ users: [] }));
    execFileSync(process.execPath, ['scripts/setup-push.mjs'], { env: { ...process.env, PUSH_DATA_DIR: directory, VAPID_SUBJECT: 'mailto:tests@example.test' } });
    server = await start(directory, true, { APP_ADMIN_EMAILS: 'maintainer@example.org' });
    assert.equal((await fetch(server.origin)).status, 503);
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { users: [] }, 'no test identities are invented');
    const users = ['alice@example.org', 'bob@example.org', 'maintainer@example.org'].map(email => ({ email, immichUserId: null }));
    await writeFile(path, JSON.stringify({ users }));
    const page = await (await fetch(server.origin)).text();
    for (const user of users) assert.ok(page.includes(user.email));
    assert.equal((await fetch(server.origin + '/admin')).status, 403, 'first configured account is not automatically an admin');
    const switchTo = (email: string) => fetch(server!.origin + '/api/local/identity', {
      method: 'POST', headers: { Origin: 'http://localhost:3000', 'Content-Type': 'application/json' }, body: JSON.stringify({ user: email })
    });
    assert.equal((await switchTo('unconfigured@example.org')).status, 400);
    const switched = await switchTo('maintainer@example.org');
    assert.equal(switched.status, 200);
    const cookie = switched.headers.getSetCookie().find(value => value.startsWith('local-test-user='))!.split(';')[0];
    assert.equal((await fetch(server.origin + '/admin', { headers: { Cookie: cookie } })).status, 200);
    await writeFile(path, JSON.stringify({ users: users.slice(0, 2) }));
    const removed = await fetch(server.origin, { headers: { Cookie: cookie }, redirect: 'manual' });
    assert.equal(removed.status, 303, 'removed users are redirected after clearing their selection');
    assert.equal(removed.headers.get('location'), '/');
    assert.ok(removed.headers.get('set-cookie')!.includes('local-test-user='));
    const stale = await fetch(server.origin, { headers: { Cookie: 'local-test-user=alice' }, redirect: 'manual' });
    assert.equal(stale.status, 303, 'an old short-name selection is cleared without a hardcoded-name migration');
    assert.ok(stale.headers.get('set-cookie')!.includes('Max-Age=0'));
    const recovered = await fetch(server.origin);
    assert.equal(recovered.status, 200);
    assert.ok((await recovered.text()).includes('alice@example.org'));
  } finally {
    if (server) await stop(server.child);
    await rm(directory, { recursive: true });
  }
});
