import { userId } from '#lib/server/auth/user.ts';
import { accessibleAlbums } from '#lib/server/immich/access.ts';
import { immichRuntime, mappingStore, credentialStore } from '#lib/server/immich/runtime.ts';
import type { PageServerLoad } from './$types';
import { watchedAlbums } from '#lib/server/immich/client.ts';

export const load: PageServerLoad = async event => {
  await event.parent();
  const email = userId(event);
  const settings = await mappingStore().read();
  const own = settings.users.find(user => user.email === email);
  const credentials = await credentialStore().read();
  const mentionAliases = settings.users.filter(user => user.immichUserId && user.aliases?.length).map(user => ({
    aliases: user.aliases!, own: user.email === email
  }));
  const account = { mentionAliases, email, isAdmin: event.locals.isAdmin === true, immichUserId: own?.immichUserId ?? null, aliases: own?.aliases ?? [],
    hasApiKey: credentials[email]?.immichUserId === own?.immichUserId && !!credentials[email],
    hosted: !!event.locals.accessIdentity };
  const empty = { ...account, configured: false, albums: [], activityError: '' };
  let runtime;
  try { runtime = await immichRuntime(); }
  catch { return { ...empty, activityError: 'Immich configuration is invalid. Ask an administrator to check the server environment.' }; }
  if (!runtime) return empty;
  if (!account.hasApiKey) return { ...empty, configured: true, activityError: 'Add your Immich API key to see your albums.' };
  const { config, api, storage } = runtime;
  try {
    const albums = await accessibleAlbums(config, api, email);
    return { ...account, configured: true, activityError: '',
      albums: await Promise.all(albums.map(async album => ({ ...album,
        immichUrl: `${new URL(config.url).origin}/albums/${album.id}`, 
        watched: watchedAlbums([album], config).length > 0,
        activities: (await storage.activities(config.url, album.id)).map(({ id, assetId, createdAt }) => ({ id, assetId, createdAt }))
      }))) };
  } catch { return { ...empty, configured: true, activityError: 'Immich is unavailable.' }; }
};
