import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pollingLoop, startServerPolling } from '../src/lib/server/immich/polling';
import type { ImmichConfig } from '../src/lib/server/immich/config';

const config: ImmichConfig = { url: 'http://localhost:2283/api/', users: [], intervalSeconds: 10, fullScanSeconds: 3600 };

test('polling waits for scans, reloads configuration, recovers from errors, and uses the new interval', async () => {
  let reads = 0; let scans = 0; let failures = 0; let reports = 0;
  const delays: number[] = [];
  const poller = pollingLoop({
    config: async () => {
      reads++;
      if (reads === 1) throw new Error('private upstream detail');
      return { ...config, intervalSeconds: reads === 2 ? 10 : 20 };
    },
    scan: async () => { scans++; await setImmediate(); return { albums: scans }; },
    report: () => { reports++; }, failure: () => { failures++; },
    wait: async milliseconds => {
      assert.equal(scans, reports, 'scan and report complete before scheduling another cycle');
      delays.push(milliseconds);
      if (delays.length === 3) poller.stop();
    }
  });
  await poller.done;
  assert.deepEqual(delays, [300_000, 10_000, 20_000]);
  assert.equal(reads, 3); assert.equal(scans, 2); assert.equal(failures, 1);
});

test('stopping during a scan aborts its signal and prevents later scans or timers', async () => {
  let began!: () => void; let finish!: () => void;
  const started = new Promise<void>(resolve => began = resolve);
  const finished = new Promise<void>(resolve => finish = resolve);
  let scanSignal: AbortSignal | undefined;
  const poller = pollingLoop({
    config: async () => config,
    scan: async (_config, signal) => { scanSignal = signal; began(); await finished; },
    report: () => assert.fail('stopped scans must not report'),
    failure: () => assert.fail('shutdown is not a scan failure'),
    wait: async () => assert.fail('must not schedule after shutdown')
  });
  await started;
  poller.stop();
  assert.equal(scanSignal!.aborted, true);
  finish(); await poller.done;
});

test('server initialization reuses one loop and can restart after disposal', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'immich-polling-'));
  const environment = () => ({ PUSH_DATA_DIR: directory, IMMICH_CONFIG_FILE: join(directory, 'immich-config.json') });
  try {
    const first = await startServerPolling(environment);
    const second = await startServerPolling(environment);
    assert.equal(first, second);
    first.stop();
    const third = await startServerPolling(environment);
    assert.notEqual(first, third);
    third.stop(); await third.done;
  } finally { await rm(directory, { recursive: true }); }
});
