import { test } from 'node:test';
import assert from 'node:assert/strict';
import { immichLink } from '../src/lib/immich-link';

test('Android intents preserve the exact self-hosted web fallback and use verified Immich routes', () => {
  const album = '44444444-4444-4444-8444-444444444444';
  const asset = '66666666-6666-4666-8666-666666666666';
  const web = `https://photos.example/albums/${album}/photos/${asset}`;
  const intent = immichLink(web, 'Mozilla Android');
  assert.ok(intent.startsWith(`intent://my.immich.app/photos/${asset}#Intent;`));
  assert.ok(intent.includes(`S.browser_fallback_url=${encodeURIComponent(web)};`));
  assert.equal(immichLink(web, 'iPhone'), web);
  assert.equal(immichLink(web, ''), web);
  assert.ok(immichLink(`https://photos.example/albums/${album}`, 'Android').startsWith(`intent://my.immich.app/albums/${album}#Intent;`));
});
