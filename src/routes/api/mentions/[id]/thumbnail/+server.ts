import { error } from '@sveltejs/kit';
import { userId } from '#lib/server/auth/user.ts';
import { pushStorage } from '#lib/server/push/storage.ts';
import type { RequestHandler } from './$types';
import { notificationImage } from '#lib/server/immich/notification-image.ts';
import { mentionActivity } from '#lib/server/immich/mention-access.ts';
import { upstreamError } from '#lib/server/immich/runtime.ts';
export const GET: RequestHandler = async event => {
  const mention = await pushStorage.mention(event.params.id, userId(event), event.url.origin);
  if (!mention) error(404, 'Mention not found.');
  if (mention.source) {
    const live = await mentionActivity(mention);
    if (!live.activity.assetId) error(404, 'This comment has no photo.');
    try {
      const size = event.url.searchParams.get('size');
      // Notification images use the budgeted rendition at the query-free URL.
      // Explicit preview requests are for detail pages; thumbnails remain opt-in.
      const image = size === 'preview' || size === 'thumbnail'
        ? await live.runtime.api.thumbnail(live.activity.assetId, size)
        : await notificationImage(live.runtime.api, live.activity.assetId);
      return new Response(image.bytes, { headers: { 'Content-Type': image.contentType, 'Cache-Control': 'private, no-store' } });
    } catch (cause) { upstreamError(cause); }
  }
  error(404, 'This mention has no Immich image.');
};
