import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('push setup requires an operator contact for new keys and preserves existing private configuration', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'immich-setup-'));
  const provision = (subject: string) => execFileSync(process.execPath, ['scripts/setup-push.mjs'], {
    env: { ...process.env, PUSH_DATA_DIR: directory, VAPID_SUBJECT: subject }, stdio: 'pipe'
  });
  try {
    assert.throws(() => provision(''), /VAPID_SUBJECT/);
    assert.throws(() => provision('http://example.org'), /VAPID_SUBJECT/);
    await assert.rejects(stat(join(directory, 'push-config.json')), { code: 'ENOENT' });
    provision('mailto:operator@example.org');
    const before = await readFile(join(directory, 'push-config.json'), 'utf8');
    const config = JSON.parse(before);
    assert.equal(config.subject, 'mailto:operator@example.org');
    assert.deepEqual(Object.keys(config).sort(), ['privateKey', 'publicKey', 'subject']);
    assert.equal((await stat(join(directory, 'push-config.json'))).mode & 0o777, 0o600);
    provision('');
    assert.equal(await readFile(join(directory, 'push-config.json'), 'utf8'), before);
  } finally { await rm(directory, { recursive: true }); }
});
