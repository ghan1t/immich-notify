import { test } from 'node:test';
import assert from 'node:assert/strict';
import { notificationContent, notificationTarget } from '../src/lib/push-notification';
import { sampleMention } from './fixtures/mention';

test('mention payload renders the private image and clicks through to the stable detail route', () => {
  const origin = 'http://localhost:5173';
  const { title, options } = notificationContent({
    title: 'Bob mentioned you', body: sampleMention.comment,
    image: sampleMention.image, url: sampleMention.url, sentAt: '2026-10-22T10:00:00Z'
  }, origin);
  assert.equal(title, 'Bob mentioned you');
  assert.equal(options.body, sampleMention.comment);
  assert.equal(options.image, origin + sampleMention.image);
  const target = notificationTarget(options.data, origin);
  assert.equal(target.pathname, sampleMention.url);
  assert.equal(target.searchParams.get('from'), 'notification');
  assert.equal(target.searchParams.get('sentAt'), '2026-10-22T10:00:00Z');
});

test('malformed or foreign payloads preserve text fallback and cannot navigate or fetch foreign media', () => {
  const origin = 'http://localhost:5173';
  for (const value of [undefined, null, 42, [], { title: {}, body: [], url: 'https://evil.test', image: '//evil.test/photo.jpg', sentAt: {} }]) {
    const { title, options } = notificationContent(value, origin);
    assert.equal(title, 'immich notify');
    assert.equal(options.body, 'You have a new mention.');
    assert.equal(options.image, undefined);
    assert.equal(notificationTarget(options.data, origin).href, origin + '/?from=notification');
    assert.equal(notificationTarget(value, origin).origin, origin);
  }
  // Removed diagnostic targets fall back to the inbox.
  assert.equal(notificationTarget({ url: '/push/test' }, origin).pathname, '/');
});


test('persisted mention links and thumbnails stay on the same origin', () => {
  const id = 'fa3a969d-1e11-4a11-8a11-111111111111';
  const url = `/mentions/${id}`;
  const image = `/api/mentions/${id}/thumbnail`;
  const origin = 'http://localhost:5173';
  const content = notificationContent({ url, image }, origin);
  assert.equal(notificationTarget(content.options.data, origin).pathname, url);
  assert.equal(content.options.image, origin + image);
  for (const suffix of ['/../../secret', '?url=https://evil.test', '%2f..']) {
    const rejected = notificationContent({ url: url + suffix, image: image + suffix }, origin);
    assert.equal(rejected.options.image, undefined);
    assert.equal(notificationTarget(rejected.options.data, origin).pathname, '/');
  }
});

test('notification images accept only query-free private proxy paths', () => {
  const image = '/api/mentions/fa3a969d-1e11-4a11-8a11-111111111111/thumbnail';
  const origin = 'https://notify.example';
  assert.equal(notificationContent({ image }, origin).options.image, origin + image);
  for (const query of ['?size=preview', '?size=notification', '?size=notification&url=https://evil.test', '#fragment', '?size=original']) {
    assert.equal(notificationContent({ image: image + query }, origin).options.image, undefined);
  }
});
