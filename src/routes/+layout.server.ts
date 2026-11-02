import type { LayoutServerLoad } from './$types';
import { mappingStore, credentialStore } from '#lib/server/immich/runtime.ts';
import { userId } from '#lib/server/auth/user.ts';
import { pushStorage } from '#lib/server/push/storage.ts';

export const load: LayoutServerLoad = async (event) => {
  const store = mappingStore();
  const email = userId(event);
  await store.register({ email });
  await pushStorage.user(email);
  const own = (await store.read()).users.find(user => user.email === userId(event));
  const credential = (await credentialStore().read())[email];
  return { email: userId(event), immichUserId: own?.immichUserId ?? null, aliases: own?.aliases ?? [], isAdmin: event.locals.isAdmin === true, hosted: !!event.locals.accessIdentity,
    hasApiKey: !!credential && credential.immichUserId === own?.immichUserId,
    user: email, localUsers: __LOCAL_AUTH__ && !event.locals.accessIdentity ? (await store.read()).users.map(user => user.email) : [] };
};
