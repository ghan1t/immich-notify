import { error, json } from '@sveltejs/kit';
import { userId } from '#lib/server/auth/user.ts';
import { requireSameOrigin } from '#lib/server/push/session.ts';
import { pushStorage } from '#lib/server/push/storage.ts';
import type { RequestHandler } from './$types';

export const DELETE: RequestHandler = async event => {
  requireSameOrigin(event);
  if (!await pushStorage.removeOwned(event.params.id, userId(event), event.url.origin)) error(404, 'Device not found.');
  return json({ removed: true });
};
