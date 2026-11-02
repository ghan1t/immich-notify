import { replyAlias } from '#lib/server/immich/replies.ts';
import { error } from '@sveltejs/kit';
import { userId } from '#lib/server/auth/user.ts';
import { authorizedActivity } from '#lib/server/immich/access.ts';
import { immichRuntime, upstreamError } from '#lib/server/immich/runtime.ts';
import type { PageServerLoad } from './$types';
export const load: PageServerLoad = async event => {
  const runtime = await immichRuntime();
  if (!runtime) error(404, 'Immich is not configured.');
  try {
    const live = await authorizedActivity(runtime.config, runtime.api, runtime.storage, userId(event), event.params.albumId, event.params.activityId);
    return { ...live, replyAlias: replyAlias(runtime.config.users, live.activity.authorId) };
  } catch (cause) { upstreamError(cause); }
};
