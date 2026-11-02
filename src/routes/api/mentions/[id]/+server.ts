import { error, json } from '@sveltejs/kit';
import { userId } from '#lib/server/auth/user.ts';
import { pushStorage } from '#lib/server/push/storage.ts';
import { requireSameOrigin } from '#lib/server/push/session.ts';
import type { RequestHandler } from './$types';
export const PATCH: RequestHandler = async event => {
  requireSameOrigin(event);
  if (!await pushStorage.markRead(event.params.id, userId(event), event.url.origin)) error(404, 'Mention not found.');
  return json({ read: true });
};
