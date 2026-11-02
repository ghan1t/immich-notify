import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair, exportJWK, createLocalJWKSet, SignJWT } from 'jose';
import { accessConfig, verifyAccessToken } from '../src/lib/server/auth/access';
import { deviceStorageId } from '../src/lib/server/auth/device';
import { accountEmail } from '../src/lib/server/auth/email';
import { userId } from '../src/lib/server/auth/user';
import type { RequestEvent } from '@sveltejs/kit';
import { localUser } from '../src/lib/server/auth/local-profile';

const env = {
  CF_ACCESS_TEAM_DOMAIN: 'https://example-team.cloudflareaccess.com',
  CF_ACCESS_AUD: 'test-audience', APP_ORIGIN: 'https://notify.example.test',
  APP_ADMIN_EMAILS: ' Alice@example.com , bob@example.com '
};

test('hosted configuration requires a fixed HTTPS origin, team issuer and audience', () => {
  const config = accessConfig(env);
  assert.equal(config.issuer, env.CF_ACCESS_TEAM_DOMAIN);
  assert.deepEqual(config.adminEmails, ['alice@example.com', 'bob@example.com']);
  for (const invalid of [
    { CF_ACCESS_AUD: '' }, { APP_ORIGIN: 'http://localhost:3000' },
    { APP_ORIGIN: 'https://notify.example.test/path' },
    { CF_ACCESS_TEAM_DOMAIN: 'https://example-team.cloudflareaccess.com.evil.test' },
    { CF_ACCESS_TEAM_DOMAIN: 'https://user@example-team.cloudflareaccess.com' }
  ]) assert.throws(() => accessConfig({ ...env, ...invalid }));
});

test('Access verification accepts only correctly signed, unexpired human app tokens for this issuer and audience', async () => {
  const config = accessConfig(env);
  const pair = await generateKeyPair('RS256');
  const publicKey = { ...await exportJWK(pair.publicKey), kid: 'test-key', alg: 'RS256' };
  const keys = createLocalJWKSet({ keys: [publicKey] });
  const sign = (claims = {}, key = pair.privateKey) => new SignJWT({
    type: 'app', email: 'Alice@example.com', sub: 'user-1',
    iss: config.issuer, aud: config.audience, iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 300, ...claims
  }).setProtectedHeader({ alg: 'RS256', kid: 'test-key' }).sign(key);
  assert.deepEqual(await verifyAccessToken(await sign(), config, keys), {
    subject: 'user-1', email: 'alice@example.com', issuer: config.issuer
  });
  for (const claims of [
    { iss: 'https://evil.test' }, { aud: 'other-app' }, { exp: 1 },
    { nbf: Math.floor(Date.now() / 1000) + 3600 }, { type: 'service' },
    { sub: '' }, { email: '' }, { exp: undefined }
  ]) await assert.rejects(verifyAccessToken(await sign(claims), config, keys));
  const attacker = await generateKeyPair('RS256');
  await assert.rejects(verifyAccessToken(await sign({}, attacker.privateKey), config, keys));
  await assert.rejects(verifyAccessToken('not-a-jwt', config, keys));
});

test('the same browser cookie is isolated by verified Access subject and issuer', () => {
  const alice = { subject: 'alice', issuer: env.CF_ACCESS_TEAM_DOMAIN, email: 'alice@example.com' };
  const bob = { ...alice, subject: 'bob', email: 'bob@example.com' };
  const id = deviceStorageId('device-cookie', alice);
  assert.equal(id, deviceStorageId('device-cookie', { ...alice, email: 'new-email@example.com' }));
  assert.notEqual(id, deviceStorageId('device-cookie', bob));
  assert.notEqual(id, deviceStorageId('another-device', alice));
  assert.notEqual(id, deviceStorageId('device-cookie', { ...alice, issuer: 'https://other.cloudflareaccess.com' }));
  assert.equal(accountEmail(' Alice@Example.com '), accountEmail(alice.email));
  assert.notEqual(accountEmail(alice.email), accountEmail(bob.email));
  assert.throws(() => accountEmail('not-an-email'));
  assert.equal(deviceStorageId('local-cookie'), 'local-cookie');
});


test('APP_ADMIN_EMAILS alone controls administrator rights', () => {
  assert.deepEqual(accessConfig({ ...env, APP_ADMIN_EMAILS: ' admin@example.com ' }).adminEmails, ['admin@example.com']);
  assert.deepEqual(accessConfig({ ...env, APP_ADMIN_EMAILS: '' }).adminEmails, []);
  assert.deepEqual(accessConfig({ ...env, APP_ADMIN_EMAILS: undefined }).adminEmails, []);
});

test('local mode selects only configured accounts without built-in users', () => {
  const users = [{ email: 'alice@example.org', immichUserId: null }, { email: 'bob@example.org', immichUserId: null }, { email: 'carol@example.org', immichUserId: null }];
  assert.equal(localUser(users), 'alice@example.org');
  assert.equal(localUser(users, 'BOB@example.org'), 'bob@example.org');
  assert.equal(localUser(users, 'carol@example.org'), 'carol@example.org');
  assert.throws(() => localUser(users, 'alice'));
  assert.throws(() => localUser(users, 'unknown@example.org'));
  assert.throws(() => localUser([]));
});

test('verified email alone owns accounts in both local and Access mode', () => {
  const event = (email: string, subject: string) => ({ locals: { accessIdentity: { email, subject, issuer: env.CF_ACCESS_TEAM_DOMAIN } } }) as RequestEvent;
  assert.equal(userId(event(' Alice@Example.test ', 'first-subject')), 'alice@example.test');
  assert.equal(userId(event('alice@example.test', 'second-subject')), 'alice@example.test');
  assert.equal(userId({ locals: { localEmail: 'bob@example.test' } } as unknown as RequestEvent), 'bob@example.test');
  assert.throws(() => userId(event('not-an-email', 'subject')));
});
