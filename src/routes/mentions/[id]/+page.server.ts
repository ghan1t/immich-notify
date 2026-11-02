import { replyAlias } from '#lib/server/immich/replies.ts';
import { error } from '@sveltejs/kit';
import { userId } from '#lib/server/auth/user.ts';
import { pushStorage } from '#lib/server/push/storage.ts';
import type { PageServerLoad } from './$types';
import { mentionActivity } from '#lib/server/immich/mention-access.ts';
export const load: PageServerLoad = async event => {
  const mention = await pushStorage.mention(event.params.id, userId(event), event.url.origin);
  if (!mention) error(404, 'Mention not found.');
  const live = mention.source ? await mentionActivity(mention) : null;
  return { mention: live ? { ...mention, author: live.activity.author, comment: live.activity.comment, album: live.album.name, assetId: live.activity.assetId } : mention,
    reply: live ? { albumId: live.album.id, activityId: live.activity.id, alias: replyAlias(live.runtime.config.users, live.activity.authorId) } : null,
    immichUrl: live?.immichUrl ?? null };
};
