import { test } from 'node:test';
import assert from 'node:assert/strict';
import { notificationImage, notificationImageLimit } from '../src/lib/server/immich/notification-image';

test('notification images use the larger preview within budget and fall back for oversized previews', async () => {
  const calls: string[] = [];
  let previewBytes = notificationImageLimit;
  const api = { async thumbnail(_id: string, size = 'thumbnail') {
    calls.push(size);
    return { bytes: new Uint8Array(size === 'preview' ? previewBytes : 100), contentType: 'image/jpeg' };
  } };
  assert.equal((await notificationImage(api, 'asset')).bytes.byteLength, notificationImageLimit);
  assert.deepEqual(calls, ['preview']);
  calls.length = 0; previewBytes++;
  assert.equal((await notificationImage(api, 'asset')).bytes.byteLength, 100);
  assert.deepEqual(calls, ['preview', 'thumbnail']);
});

test('notification image failures and oversized fallbacks are not returned as successful images', async () => {
  await assert.rejects(notificationImage({ async thumbnail() { throw new Error('Access denied'); } }, 'asset'), /Access denied/);
  await assert.rejects(notificationImage({ async thumbnail() {
    return { bytes: new Uint8Array(notificationImageLimit + 1), contentType: 'image/jpeg' };
  } }, 'asset'), /budget/);
});
