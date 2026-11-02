import { error } from '@sveltejs/kit';
import { userId } from '#lib/server/auth/user.ts';
import { authorizedActivity, ImmichNotFound } from '#lib/server/immich/access.ts';
import { immichRuntime, upstreamError } from '#lib/server/immich/runtime.ts';
import type { RequestHandler } from './$types';
export const GET: RequestHandler = async event => {
  const runtime = await immichRuntime();
  if (!runtime) error(404, 'Immich is not configured.');
  try {
    const { activity } = await authorizedActivity(runtime.config, runtime.api, runtime.storage, userId(event), event.params.albumId, event.params.activityId);
    if (!activity.assetId) throw new ImmichNotFound();
    const image = await runtime.api.forUser(userId(event)).thumbnail(activity.assetId, event.url.searchParams.get('size') === 'preview' ? 'preview' : 'thumbnail');
    return new Response(image.bytes, { headers: { 'Content-Type': image.contentType, 'Cache-Control': 'private, no-store' } });
  } catch (cause) { upstreamError(cause); }
};
