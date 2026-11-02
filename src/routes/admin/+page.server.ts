import { error } from '@sveltejs/kit';
import { mappingStore, credentialStore } from '#lib/server/immich/runtime.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async event => {
  if (!event.locals.isAdmin) error(403, 'Administrator access required.');
  await event.parent();
  const settings = await mappingStore().read();
  const credentials = await credentialStore().read();
  return { mappings: settings.users.map(user => ({ ...user,
    hasApiKey: !!credentials[user.email] && credentials[user.email].immichUserId === user.immichUserId
  })) };
};
