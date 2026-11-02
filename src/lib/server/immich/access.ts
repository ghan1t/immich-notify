import type { ImmichConfig } from './config';
import type { ImmichApi } from './types';
import { eligible, uuid } from './types';
import type { ImmichStorage } from './storage';

export class ImmichNotFound extends Error {}
export function mappedUser(config: ImmichConfig, email: string) {
  return config.users.find(user => user.email === email)?.immichUserId;
}
export async function accessibleAlbums(config: ImmichConfig, api: ImmichApi, email: string) {
  const user = mappedUser(config, email);
  if (!user) return [];
  const scoped = api.forUser?.(email) ?? api;
  const albums = await (scoped.userAlbums ? scoped.userAlbums() : scoped.albums());
  return albums.filter(album => album.participants.some(person => person.id === user));
}
export async function authorizedActivity(config: ImmichConfig, api: ImmichApi, storage: ImmichStorage, email: string, albumId: string, activityId: string) {
  const user = mappedUser(config, email);
  if (!user || !uuid(albumId) || !uuid(activityId) || (config.albumIds && !config.albumIds.includes(albumId))) throw new ImmichNotFound();
  api = api.forUser?.(email) ?? api;
  // Membership is checked against Immich on EVERY request, including thumbnail requests.
  // The worker's stored visibility or a successful earlier page load is insufficient.
  const album = await api.album(albumId);
  if (!eligible(album) || !album.participants.some(person => person.id === user)) throw new ImmichNotFound();
  const stored = await storage.activity(config.url, albumId, activityId);
  if (!stored) throw new ImmichNotFound();
  const activity = (await api.activities(albumId)).find(item => item.id === activityId);
  if (!activity) throw new ImmichNotFound();
  if (activity.assetId && !(await api.albums(activity.assetId)).some(item => item.id === albumId)) throw new ImmichNotFound();
  const base = new URL(config.url).origin;
  const immichUrl = activity.assetId ? `${base}/albums/${album.id}/photos/${activity.assetId}` : `${base}/albums/${album.id}`;
  return { album, activity, baseline: stored.baseline, immichUrl };
}
