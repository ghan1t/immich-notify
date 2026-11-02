import { setTimeout } from 'node:timers/promises';
import { immichConfig, type ImmichConfig } from './config';
import { ImmichPool } from './pool';
import { CommentWatcher } from './watcher';

interface PollingOptions {
  config: () => Promise<ImmichConfig | null>;
  scan: (config: ImmichConfig, signal: AbortSignal) => Promise<unknown>;
  report: (result: unknown) => void;
  failure: () => void;
  wait?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
}

// Await each scan before waiting: slow requests never overlap the next cycle.
// Errors are contained here so an Immich outage cannot stop the web server.
export function pollingLoop(options: PollingOptions) {
  const controller = new AbortController();
  const { signal } = controller;
  const wait = options.wait ?? ((milliseconds, signal) => setTimeout(milliseconds, undefined, { signal, ref: false }));
  const done = (async () => {
    let seconds = 300;
    while (!signal.aborted) {
      try {
        const config = await options.config();
        if (signal.aborted) break;
        if (config) {
          seconds = config.intervalSeconds;
          const result = await options.scan(config, signal);
          if (!signal.aborted) options.report(result);
        }
      } catch {
        if (!signal.aborted) options.failure();
      }
      if (!signal.aborted) {
        try { await wait(seconds * 1000, signal); }
        catch { if (!signal.aborted) throw new Error('Polling timer failed.'); }
      }
    }
  })();
  return { done, signal, stop: () => controller.abort() };
}

type Poller = ReturnType<typeof pollingLoop>;
const state = globalThis as typeof globalThis & { __immichPoller?: Poller };

export async function startServerPolling(environment: () => NodeJS.ProcessEnv) {
  // init or development module reloads must not create a second active loop.
  if (state.__immichPoller) {
    if (!state.__immichPoller.signal.aborted) return state.__immichPoller;
    await state.__immichPoller.done;
  }
  const poller = pollingLoop({
    config: () => immichConfig(environment()),
    scan: (config, signal) => new CommentWatcher(config, new ImmichPool(config)).scan(signal),
    report: result => console.log(JSON.stringify({ time: new Date().toISOString(), ...result as object })),
    // Never log raw upstream errors, credentials or private comment content.
    failure: () => console.error('Immich scan failed. Check connectivity, read permissions, configuration, and that only one watcher is running.')
  });
  state.__immichPoller = poller;
  const stop = () => poller.stop();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  process.once('sveltekit:shutdown', stop);
  const cleanup = () => {
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
    process.removeListener('sveltekit:shutdown', stop);
    if (state.__immichPoller === poller) delete state.__immichPoller;
  };
  void poller.done.then(cleanup, () => {
    cleanup();
    console.error('Immich polling stopped unexpectedly. Restart the application.');
  });
  return poller;
}
