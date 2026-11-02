import { userId } from '#lib/server/auth/user.ts';
import { visibleInbox } from '#lib/server/immich/mention-access.ts';
import type { PageServerLoad } from './$types';
export const load: PageServerLoad = async event => ({ mentions: await visibleInbox(userId(event), event.url.origin) });
