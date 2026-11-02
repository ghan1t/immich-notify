import { json } from '@sveltejs/kit';
import { userId } from '#lib/server/auth/user.ts';
import { visibleInbox } from '#lib/server/immich/mention-access.ts';
import type { RequestHandler } from './$types';
export const GET: RequestHandler = async event => json({ mentions: await visibleInbox(userId(event), event.url.origin) });
