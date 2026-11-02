import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, stat, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ImmichSettingsStore, MappingNotFound, AliasConflict } from '../src/lib/server/immich/settings';
import { immichConfig } from '../src/lib/server/immich/config';
import { authorizeMapping, MappingDenied } from '../src/lib/server/immich/mapping-policy';
import { ImmichClient } from '../src/lib/server/immich/client';
import { CommentWatcher } from '../src/lib/server/immich/watcher';
import { ImmichStorage } from '../src/lib/server/immich/storage';
import { ids, rawAlbum, rawActivity, fixtureKey } from './fixtures/immich';

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'immich-mappings-'));
  return { directory, path: join(directory, 'immich-config.json'), environment: { PUSH_DATA_DIR: directory, IMMICH_URL: 'http://127.0.0.1:2283', IMMICH_API_KEY: fixtureKey } };
}

test('registration and mapping updates create private JSON, preserve IDs on login, and serialize concurrent writers', async () => {
  const f = await fixture(); const store = new ImmichSettingsStore(f.path);
  try {
    await Promise.all(Array.from({ length: 12 }, (_, index) => new ImmichSettingsStore(f.path).register({ email: `${index}@example.test` })));
    assert.equal((await store.read()).users.length, 12);
    await Promise.all(Array.from({ length: 12 }, (_, index) => new ImmichSettingsStore(f.path).setMapping(`${index}@example.test`, ids.alice)));
    assert.ok((await store.read()).users.every(user => user.immichUserId === ids.alice));
    await store.register({ email: ' 0@EXAMPLE.TEST ' });
    assert.equal((await store.read()).users.length, 12, 'normalized email is the sole account key');
    assert.equal((await store.read()).users[0].immichUserId, ids.alice);
    assert.equal((await stat(f.path)).mode & 0o777, 0o600);
    const raw = JSON.parse(await readFile(f.path, 'utf8'));
    assert.deepEqual(Object.keys(raw), ['users']);
    await store.setMapping('0@example.test', null);
    assert.equal((await store.read()).users.find(user => user.email === '0@example.test')!.immichUserId, null);
    await assert.rejects(store.setMapping('unknown@example.test', ids.alice), MappingNotFound);
    await assert.rejects(store.setMapping('0@example.test', 'bad'));
    const assignments = await Promise.allSettled([
      store.setMapping('0@example.test', ids.alice, ['Alice']),
      new ImmichSettingsStore(f.path).setMapping('1@example.test', ids.bob, ['ALICE'])
    ]);
    assert.equal(assignments.filter(result => result.status === 'fulfilled').length, 1, 'a handle cannot be concurrently assigned twice');
    assert.ok(assignments.some(result => result.status === 'rejected' && result.reason instanceof AliasConflict));
    const aliased = (await store.read()).users.find(user => user.aliases?.some(alias => alias.toLowerCase() === 'alice'))!;
    const originalAliases = aliased.aliases;
    await store.register({ email: aliased.email.toUpperCase() });
    await store.setMapping(aliased.email, null);
    assert.deepEqual((await new ImmichSettingsStore(f.path).read()).users.find(user => user.email === aliased.email)!.aliases, originalAliases, 'login, unlink and restart preserve configured alias spelling');
  } finally { await rm(f.directory, { recursive: true }); }
});

test('malformed mapping files are retained rather than overwritten; legacy connection/timing fields are dropped on save', async () => {
  const f = await fixture(); const store = new ImmichSettingsStore(f.path);
  try {
    await writeFile(f.path, 'corrupt');
    await assert.rejects(store.register({ email: 'alice@example.test' }));
    assert.equal(await readFile(f.path, 'utf8'), 'corrupt');
    await writeFile(f.path, JSON.stringify({ url: 'http://old', apiKey: 'old', intervalSeconds: 30, fullScanSeconds: 300, albumIds: [ids.album], users: [{ email: 'alice@example.test', immichUserId: ids.alice, aliases: ['Alice'] }] }));
    await store.register({ email: 'alice@example.test' });
    const saved = JSON.parse(await readFile(f.path, 'utf8'));
    assert.deepEqual(Object.keys(saved).sort(), ['albumIds', 'users']);
    assert.equal(saved.users[0].immichUserId, ids.alice);
    assert.equal(saved.users[0].email, 'alice@example.test');
    assert.deepEqual(Object.keys(saved.users[0]).sort(), ['aliases', 'email', 'immichUserId']);
    assert.deepEqual(saved.users[0].aliases, ['Alice']);
    assert.deepEqual(saved.albumIds, [ids.album]);
  } finally { await rm(f.directory, { recursive: true }); }
});

test('mapping policy requires verified ownership for hosted self-service and admin rights for other users', async () => {
  let verified = 0;
  const verify = async (id: string, email: string) => { verified++; return id === ids.alice && email === 'alice@example.test'; };
  const actor = { email: 'alice@example.test', isAdmin: false };
  await authorizeMapping(actor, actor.email, ids.alice, verify);
  await assert.rejects(authorizeMapping(actor, actor.email, ids.bob, verify), MappingDenied);
  const before = verified;
  await assert.rejects(authorizeMapping(actor, 'someone-else', ids.alice, verify), MappingDenied);
  assert.equal(verified, before, 'no upstream lookup when targeting another user');
  await authorizeMapping(actor, actor.email, null, verify);
  assert.equal(verified, before, 'unlink does not need upstream availability');
  await authorizeMapping({ ...actor, isAdmin: true }, 'someone-else', ids.bob, verify);
  assert.equal(verified, before, 'admin can map differing email accounts without an upstream lookup');
  await assert.rejects(authorizeMapping(actor, actor.email, ids.bob, verify), MappingDenied);
});

test('SDK key enrollment identifies the authenticated key owner using users/me', async () => {
  const config = { url: 'http://127.0.0.1:2283/api/', apiKey: fixtureKey, users: [], intervalSeconds: 300, fullScanSeconds: 3600 };
  const api = new ImmichClient({ ...config, apiKey: fixtureKey }, async (url, key) => {
    assert.equal(url.pathname, '/api/users/me'); assert.equal(key, fixtureKey);
    return Response.json({ id: ids.alice, email: 'ALICE@example.test' });
  });
  assert.deepEqual(await api.me(), { id: ids.alice, email: 'alice@example.test' });
});

test('restoring mappings with no SQLite file creates a fresh baseline, without new mentions or notifications', async () => {
  const f = await fixture(); const store = new ImmichSettingsStore(f.path);
  try {
    await store.register({ email: 'alice@example.test' });
    await store.setMapping('alice@example.test', ids.alice);
    const transport = async (url: URL) => Response.json(url.pathname === '/api/albums' ? [rawAlbum()] : [rawActivity()]);
    const scan = async () => {
      const config = (await immichConfig(f.environment))!;
      return new CommentWatcher(config, new ImmichClient({ ...config, apiKey: fixtureKey }, transport), new ImmichStorage(f.directory)).scan();
    };
    assert.equal((await scan()).baselined, 1);
    await rm(join(f.directory, 'immich-notify.sqlite'));
    const result = await scan();
    assert.equal(result.baselined, 1); assert.equal(result.newActivities, 0);
    assert.equal((await store.read()).users[0].immichUserId, ids.alice);
    assert.deepEqual(await new ImmichStorage(f.directory).inbox('alice@example.test', 'http://localhost:5173'), []);
    await store.setMapping('alice@example.test', null);
    assert.equal((await immichConfig(f.environment))!.users.length, 0, 'next config load immediately sees website mapping changes');
  } finally { await rm(f.directory, { recursive: true }); }
});
