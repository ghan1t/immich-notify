import { error } from '@sveltejs/kit';
import type { Mention } from '../push/storage';
import { immichRuntime, upstreamError } from './runtime';
import { authorizedActivity } from './access';
import { pushStorage } from '../push/storage';
import type { ImmichApi } from './types';

export async function mentionActivity(mention: Mention) {
  const runtime = await immichRuntime();
  if (!runtime || runtime.config.url !== mention.source) error(404, 'Mention is no longer accessible.');
  try {
    const result = await authorizedActivity(runtime.config, runtime.api, runtime.storage, mention.owner, mention.albumId!, mention.activityId!);
    return { ...result, runtime: { ...runtime, api: runtime.api.forUser(mention.owner) } };
  } catch (cause) { upstreamError(cause); }
}

// Share live lookups within this request, so an inbox with many comments on the
// same album does not fetch that album and its activity list for every row.
export async function visibleInbox(owner: string, origin: string) {
  const mentions = await pushStorage.inbox(owner, origin);
  if (!mentions.some(mention => mention.source)) return mentions;
  let runtime;
  try { runtime = await immichRuntime(); } catch { return mentions.filter(mention => !mention.source); }
  if (!runtime) return mentions.filter(mention => !mention.source);
  const albums = new Map<string, ReturnType<ImmichApi['album']>>();
  const activities = new Map<string, ReturnType<ImmichApi['activities']>>();
  const assets = new Map<string, ReturnType<ImmichApi['albums']>>();
  const memo = <T>(map: Map<string, Promise<T>>, key: string, fetch: () => Promise<T>) => {
    if (!map.has(key)) map.set(key, fetch());
    return map.get(key)!;
  };
  let upstream: ImmichApi;
  try { upstream = runtime.api.forUser(owner); } catch { return mentions.filter(mention => !mention.source); }
  const api: ImmichApi = {
    album: id => memo(albums, id, () => upstream.album(id)),
    activities: id => memo(activities, id, () => upstream.activities(id)),
    albums: id => memo(assets, id ?? '', () => upstream.albums(id)),
    commentCount: id => upstream.commentCount(id), thumbnail: id => upstream.thumbnail(id)
  };
  const visible: Mention[] = [];
  for (const mention of mentions) {
    if (!mention.source) { visible.push(mention); continue; }
    if (mention.source !== runtime.config.url) continue;
    try {
      const live = await authorizedActivity(runtime.config, api, runtime.storage, owner, mention.albumId!, mention.activityId!);
      visible.push({ ...mention, author: live.activity.author, comment: live.activity.comment, album: live.album.name, assetId: live.activity.assetId });
    } catch { /* Fail closed; stored private text is never an outage fallback. */ }
  }
  return visible;
}
