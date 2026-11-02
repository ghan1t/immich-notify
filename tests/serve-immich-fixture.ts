/**
 * Interactive development fixture, never included in Docker.
 * Run `npm run immich:fixture`, then follow the printed setup commands.
 * Serves a loopback-only fake Immich API on port 2283 and writes its mappings,
 * environment and fake credentials into a separate fixture data directory.
 * Commands on stdin simulate comments, revoked access, missing photos and outages.
 * The regular SvelteKit server performs polling; no separate watcher is needed.
 */
import { createInterface } from 'node:readline';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { createImmichFixture, fixtureKey, ids, rawActivity } from './fixtures/immich';
import { CredentialStore } from '../src/lib/server/immich/credentials';

const fixture = await createImmichFixture(2283);
// All generated state is isolated from the application’s normal data directory.
const directory = resolve(process.env.PUSH_DATA_DIR || '.data');
await mkdir(directory, { recursive: true, mode: 0o700 });
const file = join(directory, 'immich-fixture.json');
const envFile = join(directory, 'immich-fixture.env');
const fixtureData = join(directory, 'immich-fixture-data');
await new CredentialStore(join(fixtureData, 'immich-credentials.json')).set('alice@example.test', { immichUserId: ids.alice, apiKey: fixtureKey });
await writeFile(file, JSON.stringify({
  users: [{ email: 'alice@example.test', immichUserId: ids.alice, aliases: ['alice'] }, { email: 'bob@example.test', immichUserId: ids.bob, aliases: ['bob'] }] }, null, 2), { mode: 0o600 });
await writeFile(envFile, `PUSH_DATA_DIR=${fixtureData}\nIMMICH_URL=${fixture.url}\nIMMICH_CONFIG_FILE=${file}\nIMMICH_POLL_INTERVAL_SECONDS=10\nIMMICH_FULL_SCAN_INTERVAL_SECONDS=30\nAPP_ADMIN_EMAILS=alice@example.test\nVAPID_SUBJECT=mailto:fixture@example.test\n`, { mode: 0o600 });
console.log(`Local fixture ready on ${fixture.url}. Settings: ${file}. Environment: ${envFile}`);
console.log(`Provision fixture push keys first:
node --env-file=${envFile} scripts/setup-push.mjs
Then start the web server (polling is integrated):
node --env-file=${envFile} node_modules/vite/bin/vite.js dev --host localhost --port 5173 --strictPort`);
console.log('Commands: add, replace, revoke, restore, offline, online, remove-photo, restore-photo, quit');
// Mutate only the in-memory fake server state; no real Immich account is touched.
const input = createInterface({ input: process.stdin, output: process.stdout });
input.on('line', line => {
  switch (line.trim()) {
    case 'add': fixture.state.comments.get(ids.album)!.push(rawActivity()); break;
    case 'replace': fixture.state.comments.get(ids.album)!.pop(); fixture.state.comments.get(ids.album)!.push(rawActivity()); break;
    case 'revoke': fixture.state.member = false; break;
    case 'restore': fixture.state.member = true; break;
    case 'offline': fixture.state.reachable = false; break;
    case 'online': fixture.state.reachable = true; break;
    case 'remove-photo': fixture.state.assetPresent = false; break;
    case 'restore-photo': fixture.state.assetPresent = true; break;
    case 'quit': input.close(); break;
    default: console.log('Unknown command.'); return;
  }
  console.log('Fixture updated. Reload the website or wait for the next scan.');
});
input.once('close', () => { void fixture.close(); });
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => input.close());
