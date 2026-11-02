import { test } from 'node:test';
import assert from 'node:assert/strict';
import { immichFailureReason } from '../src/lib/server/immich/diagnostics';
import { ImmichError } from '../src/lib/server/immich/client';
import { lanGet } from '../src/lib/server/immich/transport';

test('Immich diagnostics distinguish blocked public destinations from DNS, network and HTTP failures without exposing raw errors', async () => {
  await assert.rejects(lanGet(new URL('http://8.8.8.8/api/users/me'), 'private-key', 1000), cause => {
    assert.match(immichFailureReason(cause), /Blocked:.*public/);
    return true;
  });
  assert.match(immichFailureReason({ code: 'ENOTFOUND' }), /DNS lookup/);
  assert.match(immichFailureReason({ code: 'ECONNREFUSED' }), /Connection refused/);
  assert.match(immichFailureReason({ code: 'ETIMEDOUT' }), /timed out/);
  assert.match(immichFailureReason({ code: 'ERR_TLS_CERT_ALTNAME_INVALID' }), /TLS certificate/);
  assert.equal(immichFailureReason(new ImmichError(403)), 'Upstream HTTP 403.');
  for (const cause of [new Error('x-api-key: private-key'), { code: 'private-key', message: 'private response body' }, null]) {
    assert.equal(immichFailureReason(cause), 'Unexpected connection failure or invalid Immich response.');
  }
});
