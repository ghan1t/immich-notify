import { APP_ADMIN_EMAILS, IMMICH_POLLING_ENABLED } from '$app/env/private';
import { dev, building } from '$app/env';
import { isLoopback } from '#lib/server/push/validation.ts';
import { accessConfig, verifyAccessToken } from '#lib/server/auth/access.ts';
import { switchLocalIdentity } from '#lib/server/auth/local-identity.ts';
import { localUser } from '#lib/server/auth/local-profile.ts';
import type { Handle } from '@sveltejs/kit/hooks';
import { immichEnvironment, mappingStore } from '#lib/server/immich/runtime.ts';
import { startServerPolling } from '#lib/server/immich/polling.ts';

export const init = async () => {
  if (building || IMMICH_POLLING_ENABLED === 'false' || !immichEnvironment().IMMICH_URL) return;
  const poller = await startServerPolling(immichEnvironment);
  if (import.meta.hot) import.meta.hot.dispose(() => poller.stop());
};

export const handle: Handle = async ({ event, resolve }) => {
  let localHost = false;
  if (__LOCAL_AUTH__) {
    try { localHost = isLoopback(new URL(`http://${event.request.headers.get('host')}`).hostname); } catch { /* Invalid Host. */ }
  }
  const mode = process.env.AUTH_MODE || 'local';
  if (mode === 'access') {
    let config;
    try { config = accessConfig({ ...process.env, APP_ADMIN_EMAILS }); }
    catch { return new Response('Cloudflare Access is not configured.', { status: 503, headers: { 'Cache-Control': 'no-store' } }); }
    // Never trust an arbitrary Host/proxy origin, even with a valid Access JWT.
    if (dev || event.url.origin !== config.origin) return new Response('Request origin does not match APP_ORIGIN.', { status: 403, headers: { 'Cache-Control': 'no-store' } });
    const token = event.request.headers.get('cf-access-jwt-assertion');
    try {
      if (!token) throw new Error('Missing Access assertion.');
      event.locals.accessIdentity = await verifyAccessToken(token, config);
    } catch {
      return new Response('A valid Cloudflare Access login is required.', { status: 401, headers: { 'Cache-Control': 'no-store' } });
    }
    event.locals.isAdmin = config.adminEmails.includes(event.locals.accessIdentity.email);
  } else if (__LOCAL_AUTH__ && mode === 'local' && (dev || process.env.LOCAL_PUSH_TEST === 'true') && localHost && isLoopback(event.url.hostname) && isLoopback(event.getClientAddress())) {
    const settings = await mappingStore().read();
    if (!settings.users.length) return new Response('Local mode requires at least one user in immich-config.json. Add your accounts to that file and reload.', { status: 503, headers: { 'Cache-Control': 'no-store' } });
    try { event.locals.localEmail = localUser(settings.users, event.cookies.get('local-test-user')); }
    catch {
      event.cookies.delete('local-test-user', { path: '/' });
      // Old/removed selections should not strand the browser on an error page.
      // The redirected request has no selection and uses the first configured account.
      return new Response(null, { status: 303, headers: {
        Location: '/',
        'Cache-Control': 'no-store',
        'Set-Cookie': event.cookies.serialize('local-test-user', '', { path: '/', maxAge: 0, secure: false })
      } });
    }
    event.locals.isAdmin = (APP_ADMIN_EMAILS ?? '').split(',').map(email => email.trim().toLowerCase()).includes(event.locals.localEmail);
  } else {
    return new Response('This build requires Cloudflare Access. Local Node test builds also require a loopback connection.', { status: 403 });
  }
  const response = __LOCAL_AUTH__ && !event.locals.accessIdentity && event.url.pathname === '/api/local/identity' && event.request.method === 'POST'
    ? await switchLocalIdentity(event)
    : await resolve(event);
  response.headers.set('Cache-Control', 'private, no-store');
  response.headers.set('Referrer-Policy', 'no-referrer');
  response.headers.set('X-Content-Type-Options', 'nosniff');
  response.headers.set('Content-Security-Policy', "frame-ancestors 'none'");
  return response;
};
