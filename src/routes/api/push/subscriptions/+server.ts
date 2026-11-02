import { error, json } from '@sveltejs/kit';
import { pushStorage } from '#lib/server/push/storage.ts';
import { requireSameOrigin, sessionId, subscriptionBody } from '#lib/server/push/session.ts';
import { validateSubscription } from '#lib/server/push/validation.ts';
import type { RequestHandler } from './$types';
import { deviceLabel } from '#lib/server/push/device-label.ts';
import { userId } from '#lib/server/auth/user.ts';

export const GET: RequestHandler = async (event) => {
  const id = sessionId(event, true)!;
  let config;
  try { config = await pushStorage.config(); }
  catch { error(503, 'Run npm run push:setup, then reload this page.'); }
  const record = await pushStorage.get(id, event.url.origin);
  return json({
    publicKey: config.publicKey,
    saved: record?.owner === userId(event),
    savedAt: record?.owner === userId(event) ? record.savedAt : null,
    deviceCount: (await pushStorage.list(userId(event), event.url.origin)).length
  });
};

export const POST: RequestHandler = async (event) => {
  requireSameOrigin(event);
  const body = await subscriptionBody(event);
  let subscription;
  try { subscription = validateSubscription(body); }
  catch { error(400, 'Invalid subscription or unsupported browser push provider.'); }
  const id = sessionId(event, true)!;
  try {
    await pushStorage.save({ id, origin: event.url.origin, subscription, savedAt: new Date().toISOString(),
      owner: userId(event), deviceLabel: deviceLabel(event.request.headers.get('user-agent') ?? ''), lastSeenAt: new Date().toISOString() });
  } catch { error(409, 'Could not save subscription. Check server storage and local browser ownership.'); }
  return json({ saved: true });
};

export const DELETE: RequestHandler = async (event) => {
  requireSameOrigin(event);
  const id = sessionId(event);
  if (id) await pushStorage.removeOwned(id, userId(event), event.url.origin);
  return json({ saved: false });
};
