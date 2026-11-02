import { error } from '@sveltejs/kit';
import { ImmichError } from './client';
import { upstreamError } from './runtime';
import type { ImmichApi } from './types';
import type { MappingUser } from './settings';

export function replyAlias(users: MappingUser[], authorId: string) {
  return users.find(user => user.immichUserId === authorId && user.aliases?.length)?.aliases?.[0] ?? null;
}

export function replyText(body: unknown) {
  const text = (body as { comment?: unknown } | null)?.comment;
  if (typeof text !== 'string' || !text.trim() || text.length > 4000) error(400, 'Enter a reply of up to 4,000 characters.');
  return text.trim();
}

export async function sendReply(api: ImmichApi, albumId: string, assetId: string | null, comment: string) {
  if (!api.createComment) error(503, 'Replies are unavailable.');
  try { await api.createComment(albumId, assetId, comment); }
  catch (cause) {
    if (cause instanceof ImmichError && cause.status === 403) error(403, 'Immich denied this reply. Add activity.create to your API key permissions in Immich and make sure album comments are allowed.');
    // A network failure can occur after Immich saved the reply. Never auto-retry writes.
    if (!(cause instanceof ImmichError) || cause.status >= 500) error(503, 'Could not confirm the reply. Check Immich before sending again to avoid a duplicate.');
    upstreamError(cause);
  }
}
