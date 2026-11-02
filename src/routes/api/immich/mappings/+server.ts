import { error, json, isHttpError } from '@sveltejs/kit';
import { userId } from '#lib/server/auth/user.ts';
import { accountEmail } from '#lib/server/auth/email.ts';
import { requireSameOrigin, subscriptionBody } from '#lib/server/push/session.ts';
import { immichRuntime, mappingStore, credentialStore } from '#lib/server/immich/runtime.ts';
import { ImmichClient, ImmichError } from '#lib/server/immich/client.ts';
import { immichFailureReason } from '#lib/server/immich/diagnostics.ts';
import { validApiKey, type ImmichCredential } from '#lib/server/immich/credentials.ts';
import { MappingNotFound, AliasConflict } from '#lib/server/immich/settings.ts';
import { authorizeMapping, MappingDenied } from '#lib/server/immich/mapping-policy.ts';
import { uuid } from '#lib/server/immich/types.ts';
import { parseAliases } from '#lib/server/immich/mentions.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async event => {
  requireSameOrigin(event);
  const body = await subscriptionBody(event) as { email?: unknown; immichUserId?: unknown; aliases?: unknown; apiKey?: unknown; removeApiKey?: unknown } | null;
  if (!body || typeof body !== 'object' || Array.isArray(body) || (body.immichUserId !== null && !uuid(body.immichUserId))) error(400, 'Enter a valid Immich user ID, or unlink the account.');
  let immichUserId = typeof body.immichUserId === 'string' ? body.immichUserId.toLowerCase() : null;
  let aliases: string[] | undefined;
  try { if (body.aliases !== undefined) aliases = parseAliases(body.aliases); }
  catch (cause) { error(400, (cause as Error).message); }
  const own = userId(event);
  let target: string;
  try { target = accountEmail(body.email ?? own); } catch { error(400, 'Invalid user email.'); }
  if (target !== own && !event.locals.isAdmin) error(403, 'Only administrators can change another user’s account.');
  if (body.removeApiKey !== undefined && typeof body.removeApiKey !== 'boolean') error(400, 'Invalid key removal choice.');
  if (body.apiKey !== undefined && body.apiKey !== '' && !validApiKey(body.apiKey)) error(400, 'Invalid API key.');
  if (body.removeApiKey && body.apiKey) error(400, 'Choose either replacing or removing the API key.');
  const store = mappingStore();
  const existing = (await store.read()).users.find(user => user.email === target);
  if (target !== own && !existing) error(404, 'User not found. They must sign in first.');
  let credential: ImmichCredential | undefined;
  let keyEmail: string | undefined;
  if (body.apiKey) {
    const runtime = await immichRuntime();
    if (!runtime) error(503, 'Set IMMICH_URL before adding a key.');
    const client = new ImmichClient({ url: runtime.config.url, apiKey: body.apiKey as string });
    let permission = 'user.read';
    let operation = 'checking the key owner';
    try {
      const owner = await client.me();
      if (immichUserId && owner.id !== immichUserId) error(400, 'The API key belongs to a different Immich user ID.');
      immichUserId = owner.id; keyEmail = owner.email;
      // Probe polling endpoints where an album is available. asset.view is checked
      // when a thumbnail is requested, since an account may have no photos yet.
      permission = 'album.read'; operation = 'listing shared albums';
      const albums = await client.albums();
      if (albums.length) {
        permission = 'activity.statistics'; operation = 'reading comment counts';
        await client.commentCount(albums[0].id);
        permission = 'activity.read'; operation = 'reading comments';
        await client.activities(albums[0].id);
      }
      credential = { apiKey: body.apiKey as string, immichUserId: owner.id };
    } catch (cause) {
      if (isHttpError(cause)) throw cause;
      console.warn('Immich API key validation failed.', {
        server: new URL(runtime.config.url).origin,
        operation,
        reason: immichFailureReason(cause)
      });
      if (cause instanceof ImmichError) {
        if (cause.status === 403) error(400, `Immich denied access while ${operation}. Check that this key has ${permission} permission. Per-user keys also require user.read.`);
        if (cause.status === 401) error(400, `Immich returned HTTP 401 while ${operation}. Check that the key is valid and has ${permission} permission.`);
        error(400, `Immich returned HTTP ${cause.status} while ${operation}. Check the server URL and access permissions.`);
      }
      error(400, `Could not contact or read Immich while ${operation}. Check connectivity and the server URL.`);
    }
  }
  try {
    await authorizeMapping({ email: own, isAdmin: event.locals.isAdmin === true }, target, immichUserId,
      async (id, email) => {
        // Editing aliases does not invalidate an existing administrator-approved mapping.
        if ((await store.read()).users.some(user => user.email === own && user.immichUserId === id)) return true;
        return credential?.immichUserId === id && keyEmail === email;
      });
  } catch (cause) {
    if (cause instanceof MappingDenied) error(403, cause.message);
    throw cause;
  }
  if (target === own) await store.register({ email: own });
  try {
    await store.setMapping(target, immichUserId, aliases);
    if (credential) await credentialStore().set(target, credential);
    else if (body.removeApiKey || immichUserId === null) await credentialStore().set(target, null);
  }
  catch (cause) {
    if (cause instanceof MappingNotFound) error(404, 'User not found. They must sign in first.');
    if (cause instanceof AliasConflict) error(400, cause.message);
    error(503, 'Could not save mapping. Check the data volume permissions.');
  }
  return json({ saved: true });
};
