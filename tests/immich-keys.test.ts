import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { CredentialStore } from '../src/lib/server/immich/credentials';
import { ImmichSettingsStore } from '../src/lib/server/immich/settings';
import { immichConfig, parseConfig } from '../src/lib/server/immich/config';
import { ImmichPool } from '../src/lib/server/immich/pool';
import { ImmichError } from '../src/lib/server/immich/client';
import { ImmichStorage } from '../src/lib/server/immich/storage';
import { CommentWatcher } from '../src/lib/server/immich/watcher';
import { authorizedActivity, ImmichNotFound } from '../src/lib/server/immich/access';
import type { Activity, Album, ImmichApi } from '../src/lib/server/immich/types';
import { ids } from './fixtures/immich';
import { randomUUID } from 'node:crypto';

test('private per-user keys serialize updates and bind to the mapped ID across server URL changes', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'immich-keys-'));
  const path = join(directory, 'immich-credentials.json');
  const vault = new CredentialStore(path); const settings = new ImmichSettingsStore(join(directory, 'immich-config.json'));
  const environment = { PUSH_DATA_DIR: directory, IMMICH_URL: 'http://127.0.0.1:2283' };
  try {
    await settings.register({ email: 'alice@example.test' }); await settings.setMapping('alice@example.test', ids.alice, ['Alice']);
    await Promise.all([
      vault.set('ALICE@example.test', { immichUserId: ids.alice, apiKey: 'private-alice-key' }),
      new CredentialStore(path).set('bob@example.test', { immichUserId: ids.bob, apiKey: 'private-bob-key' })
    ]);
    assert.equal(Object.keys(await vault.read()).length, 2);
    assert.equal((await stat(path)).mode & 0o777, 0o600);
    assert.ok(!(await readFile(settings.path, 'utf8')).includes('private-alice-key'));
    assert.equal((await immichConfig(environment))!.users[0].apiKey, 'private-alice-key');
    const changed = (await immichConfig({ ...environment, IMMICH_URL: 'http://127.0.0.1:2284' }))!;
    assert.equal(changed.url, 'http://127.0.0.1:2284/api/');
    assert.equal(changed.users[0].apiKey, 'private-alice-key');
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8'))['alice@example.test'], { immichUserId: ids.alice, apiKey: 'private-alice-key' });
    await settings.setMapping('alice@example.test', ids.owner);
    assert.equal((await immichConfig(environment))!.users[0].apiKey, undefined, 'a different mapping cannot inherit a key');
    await vault.set('alice@example.test', null);
    assert.equal((await vault.read())['bob@example.test'].apiKey, 'private-bob-key');
    await writeFile(path, 'broken'); await assert.rejects(vault.set('alice@example.test', null));
    assert.equal(await readFile(path, 'utf8'), 'broken');
  } finally { await rm(directory, { recursive: true }); }
});

test('multi-key discovery polls overlapping albums once, isolates outages, and never substitutes a key for recipient authorization', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'immich-pool-'));
  const config = parseConfig({ url: 'http://127.0.0.1:2283', users: [
    { email: 'alice@example.test', immichUserId: ids.alice, apiKey: 'alice-key', aliases: ['Alice'] },
    { email: 'bob@example.test', immichUserId: ids.bob, apiKey: 'bob-key', aliases: ['Bob'] }
  ] });
  const storage = new ImmichStorage(directory);
  const participants = [{ id: ids.alice, name: 'Alice', role: 'owner' }, { id: ids.bob, name: 'Bob', role: 'viewer' }];
  const albums: Album[] = [
    { id: ids.album, name: 'Common album', participants, shared: true, hasSharedLink: false, activityEnabled: true },
    { id: ids.secondAlbum, name: 'Only Bob sees this', participants: [participants[1], { id: ids.owner, name: 'Owner', role: 'owner' }], shared: true, hasSharedLink: false, activityEnabled: true }
  ];
  const comments = new Map<string, Activity[]>(albums.map(album => [album.id, []]));
  const failures = new Set<string>(); const calls: string[] = [];
  const pool = () => new ImmichPool(config, connection => {
    const key = connection.apiKey;
    const allowed = (id: string) => key === 'bob-key' || id === ids.album;
    const check = (operation: string, id?: string) => { calls.push(`${key}:${operation}:${id ?? ''}`); if (failures.has(key)) throw new ImmichError(401); if (id && !allowed(id)) throw new ImmichError(403); };
    return {
      async albums() { check('albums'); return albums.filter(album => allowed(album.id)); },
      async album(id) { check('album', id); return albums.find(album => album.id === id)!; },
      async activities(id) { check('activities', id); return comments.get(id)!; },
      async commentCount(id) { check('count', id); return comments.get(id)!.length; },
      async thumbnail() { throw new Error('not used'); }
    } satisfies ImmichApi;
  });
  const comment = (text: string): Activity => ({ id: randomUUID(), assetId: null, authorId: ids.owner, author: 'Owner', comment: text, createdAt: new Date().toISOString() });
  try {
    await storage.user('alice@example.test'); await storage.user('bob@example.test');
    assert.equal((await new CommentWatcher(config, pool(), storage).scan()).albums, 2);
    assert.equal(calls.filter(call => call.includes(':activities:')).length, 2, 'one baseline fetch per album, not per key');
    comments.get(ids.album)!.push(comment('@Alice @Bob'));
    comments.get(ids.secondAlbum)!.push(comment('@Bob @Alice'));
    calls.length = 0;
    const report = await new CommentWatcher(config, pool(), storage).scan();
    assert.equal(report.newActivities, 2); assert.equal(report.mentionsCreated, 3);
    assert.equal(calls.filter(call => call.includes(':count:')).length, 2);
    assert.equal((await storage.inbox('alice@example.test', 'http://localhost:5173')).length, 1);
    failures.add('bob-key');
    assert.equal((await new CommentWatcher(config, pool(), storage).scan()).failed, 1);
    assert.notEqual((await storage.state(config.url, ids.secondAlbum))!.scannedAt, null, 'partial discovery preserves the unavailable account’s checkpoint');
    await assert.rejects(authorizedActivity(config, pool(), storage, 'bob@example.test', ids.album, comments.get(ids.album)![0].id), ImmichError);
    comments.get(ids.secondAlbum)!.push(comment('@Bob'));
    failures.clear();
    const recovered = await new CommentWatcher(config, pool(), storage).scan();
    assert.equal(recovered.newActivities, 1); assert.equal(recovered.baselined, 0); assert.equal(recovered.mentionsCreated, 1);
    assert.equal((await new CommentWatcher(config, pool(), storage).scan()).mentionsCreated, 0);
    config.users[1].apiKey = undefined;
    assert.throws(() => pool().forUser('bob@example.test'), ImmichNotFound);
    config.users[0].apiKey = undefined;
    await new CommentWatcher(config, pool(), storage).scan();
    assert.notEqual((await storage.state(config.url, ids.secondAlbum))!.scannedAt, null, 'temporarily having no configured keys does not erase baselines');
  } finally { await rm(directory, { recursive: true }); }
});
