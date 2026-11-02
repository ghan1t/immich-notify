import { error, json } from '@sveltejs/kit';
import { userId } from '#lib/server/auth/user.ts';
import { authorizedActivity } from '#lib/server/immich/access.ts';
import { immichRuntime, upstreamError } from '#lib/server/immich/runtime.ts';
import { requireSameOrigin, subscriptionBody } from '#lib/server/push/session.ts';
import { replyText, sendReply } from '#lib/server/immich/replies.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async event => {
  requireSameOrigin(event);
  const comment = replyText(await subscriptionBody(event));
  const runtime = await immichRuntime();
  if (!runtime) error(404, 'Immich is not configured.');
  let live;
  try {
    live = await authorizedActivity(runtime.config, runtime.api, runtime.storage, userId(event), event.params.albumId, event.params.activityId);
  } catch (cause) { upstreamError(cause); }
  await sendReply(runtime.api.forUser(userId(event)), live.album.id, live.activity.assetId, comment);
  return json({ message: 'Reply posted to Immich.' });
};
