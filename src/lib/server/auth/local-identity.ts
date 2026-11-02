import { error, json } from '@sveltejs/kit';
import { requireSameOrigin, subscriptionBody, sessionId } from '#lib/server/push/session.ts';
import { mappingStore } from '#lib/server/immich/runtime.ts';
import { localUser } from '#lib/server/auth/local-profile.ts';
import { userId } from '#lib/server/auth/user.ts';
import { pushStorage } from '#lib/server/push/storage.ts';
import type { RequestEvent } from '@sveltejs/kit';

export async function switchLocalIdentity(event: RequestEvent) {
  // The hook admits this only on loopback in explicit local mode; Access can never use it.
  if ((process.env.AUTH_MODE || 'local') !== 'local' || event.locals.accessIdentity) error(404);
  requireSameOrigin(event);
  const body = await subscriptionBody(event) as { user?: unknown };
  if (!body || typeof body.user !== 'string') error(400, 'Choose a configured account.');
  let email: string;
  try { email = localUser((await mappingStore().read()).users, body.user); }
  catch { error(400, 'Choose a configured account.'); }
  const headers = new Headers();
  if (email !== userId(event)) {
    const device = sessionId(event);
    if (device) await pushStorage.removeOwned(device, userId(event), event.url.origin);
    headers.append('Set-Cookie', event.cookies.serialize('local-push-device', '', { path: '/', maxAge: 0, secure: false }));
  }
  // This response is returned directly from the hook, so serialize cookies
  // explicitly rather than relying on route-response cookie handling.
  headers.append('Set-Cookie', event.cookies.serialize('local-test-user', email, { path: '/', httpOnly: true, sameSite: 'strict', secure: false }));
  return json({ ok: true }, { headers });
}
