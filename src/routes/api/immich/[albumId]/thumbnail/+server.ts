import { error } from '@sveltejs/kit';
import { userId } from '#lib/server/auth/user.ts';
import { mappedUser, ImmichNotFound } from '#lib/server/immich/access.ts';
import { uuid } from '#lib/server/immich/types.ts';
import { immichRuntime, upstreamError } from '#lib/server/immich/runtime.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async event => {
  if (!uuid(event.params.albumId)) error(404, 'Album not found.');
  const runtime = await immichRuntime();
  if (!runtime) error(404, 'Immich is not configured.');
  try {
    const owner = userId(event);
    const user = mappedUser(runtime.config, owner);
    if (!user) throw new ImmichNotFound();
    const api = runtime.api.forUser(owner);
    // Recheck membership and the current cover with this user's own key. Private
    // and unmonitored albums are accessible here, just as they are in Config.
    const album = await api.album(event.params.albumId);
    if (!album.participants.some(person => person.id === user) || !album.thumbnailAssetId) throw new ImmichNotFound();
    const image = await api.thumbnail(album.thumbnailAssetId);
    return new Response(image.bytes, { headers: { 'Content-Type': image.contentType, 'Cache-Control': 'private, no-store' } });
  } catch (cause) { upstreamError(cause); }
};
