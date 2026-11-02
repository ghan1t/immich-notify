import {
  createActivity, getAllAlbums, getAlbumInfo, getActivities, getActivityStatistics, viewAsset, getMyUser,
  ReactionType, AssetMediaSize, type AlbumResponseDto, type ActivityResponseDto, type UserResponseDto
} from '@immich/sdk';
import type { ImmichConfig } from './config';
import { lanGet, lanRequest } from './transport';
import { eligible, uuid, type Activity, type Album, type ImmichApi, type Participant } from './types';

export class ImmichError extends Error {
  constructor(readonly status: number) { super(`Immich request failed (HTTP ${status}).`); }
}
function person(user: Pick<UserResponseDto, 'id' | 'name'>, role: string): Participant {
  if (!user || !uuid(user.id) || typeof user.name !== 'string') throw new Error('Invalid Immich participant.');
  return { id: user.id, name: user.name, role };
}
// SDK DTOs check the API contract at compile time; validate consumed fields at runtime too.
export function parseAlbum(album: AlbumResponseDto): Album {
  if (!album || !uuid(album.id) || typeof album.albumName !== 'string' || typeof album.shared !== 'boolean' || typeof album.isActivityEnabled !== 'boolean' || !Array.isArray(album.albumUsers)) throw new Error('Invalid Immich album.');
  const participants = album.albumUsers.map(entry => {
    if (!entry || typeof entry.role !== 'string') throw new Error('Invalid Immich role.');
    return person(entry.user, entry.role);
  });
  participants.unshift(person(album.owner, 'owner'));
  return { id: album.id, name: album.albumName, shared: album.shared, hasSharedLink: album.hasSharedLink === true, activityEnabled: album.isActivityEnabled,
    thumbnailAssetId: uuid(album.albumThumbnailAssetId) ? album.albumThumbnailAssetId : null,
    participants: [...new Map(participants.map(user => [user.id, user])).values()] };
}
export function parseActivities(value: ActivityResponseDto[]): Activity[] {
  if (!Array.isArray(value)) throw new Error('Invalid Immich activities.');
  return value.filter(item => item?.type === ReactionType.Comment).map(item => {
    if (!uuid(item.id) || (item.assetId !== null && !uuid(item.assetId)) || typeof item.comment !== 'string' || typeof item.createdAt !== 'string' || !Number.isFinite(Date.parse(item.createdAt))) throw new Error('Invalid Immich comment.');
    const author = person(item.user, '');
    return { id: item.id, assetId: item.assetId, authorId: author.id, author: author.name, comment: item.comment, createdAt: item.createdAt };
  });
}

export class ImmichClient implements ImmichApi {
  constructor(readonly config: { url: string; apiKey: string }, private readonly transport = lanGet) {}

  async me() {
    const user = await getMyUser(this.options());
    if (!user || !uuid(user.id) || typeof user.email !== 'string') throw new Error('Invalid Immich user.');
    return { id: user.id.toLowerCase(), email: user.email.trim().toLowerCase() };
  }

  // Per-client options avoid changing process-global SDK URL/key defaults.
  // Each instance is bound to one user’s key; comment writes are explicitly enabled.
  private options(writeComment = false) {
    const sdkFetch: typeof fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input.toString());
      const base = new URL(this.config.url);
      const method = (init?.method ?? 'GET').toUpperCase();
      const commentWrite = writeComment && method === 'POST' && url.pathname === `${base.pathname.replace(/\/$/, '')}/activities` && typeof init?.body === 'string';
      if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname) || (!commentWrite && (method !== 'GET' || init?.body))) throw new Error('Immich request is not allowed.');
      const limit = url.pathname.endsWith('/thumbnail') && url.searchParams.get('size') !== 'preview' ? 5 * 1024 * 1024 : 16 * 1024 * 1024;
      const response = commentWrite
        ? await lanRequest(url, this.config.apiKey, limit, init!.body as string)
        : await this.transport(url, this.config.apiKey, limit);
      // Reject errors and redirects without exposing upstream error bodies.
      if (!response.ok) throw new ImmichError(response.status);
      return response;
    };
    return { baseUrl: this.config.url.replace(/\/$/, ''), headers: { 'x-api-key': this.config.apiKey }, fetch: sdkFetch } satisfies NonNullable<Parameters<typeof getAllAlbums>[1]>;
  }
  async albums(assetId?: string) {
    const albums = await getAllAlbums(assetId ? { assetId: this.id(assetId) } : { shared: true }, this.options());
    if (!Array.isArray(albums)) throw new Error('Invalid Immich album list.');
    return albums.map(parseAlbum);
  }
  async userAlbums() {
    // In v2.7.5 the unfiltered endpoint returns owned albums; shared=true also
    // includes albums shared with this account. Merge without duplicate cards.
    const responses = await Promise.all([
      getAllAlbums({}, this.options()),
      getAllAlbums({ shared: true }, this.options())
    ]);
    if (responses.some(albums => !Array.isArray(albums))) throw new Error('Invalid Immich album list.');
    return [...new Map(responses.flat().map(album => { const parsed = parseAlbum(album); return [parsed.id, parsed] as const; })).values()];
  }
  async album(id: string) {
    return parseAlbum(await getAlbumInfo({ id: this.id(id), withoutAssets: true }, this.options()));
  }
  async activities(albumId: string) {
    // Omitting level and assetId retrieves both album and photo comments.
    return parseActivities(await getActivities({ albumId: this.id(albumId), $type: ReactionType.Comment }, this.options()));
  }
  async commentCount(albumId: string) {
    const statistics = await getActivityStatistics({ albumId: this.id(albumId) }, this.options());
    if (!statistics || !Number.isSafeInteger(statistics.comments) || statistics.comments < 0) throw new Error('Invalid Immich comment count.');
    return statistics.comments;
  }
  async createComment(albumId: string, assetId: string | null, comment: string) {
    await createActivity({ activityCreateDto: { albumId: this.id(albumId), ...(assetId ? { assetId: this.id(assetId) } : {}), comment, type: ReactionType.Comment } }, this.options(true));
  }
  async thumbnail(assetId: string, size: 'thumbnail' | 'preview' = 'thumbnail') {
    const image = await viewAsset({ id: this.id(assetId), size: size === 'preview' ? AssetMediaSize.Preview : AssetMediaSize.Thumbnail }, this.options());
    const contentType = image.type.split(';')[0];
    if (!['image/jpeg', 'image/png', 'image/webp', 'image/avif'].includes(contentType)) throw new Error('Unsupported Immich thumbnail.');
    return { bytes: new Uint8Array(await image.arrayBuffer()), contentType };
  }
  private id(id: string) { if (!uuid(id)) throw new Error('Invalid Immich ID.'); return id; }
}

export function watchedAlbums(albums: Album[], config: Pick<ImmichConfig, 'albumIds'>) {
  return albums.filter(album => eligible(album) && (!config.albumIds || config.albumIds.includes(album.id)));
}
