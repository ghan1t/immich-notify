export interface Participant { id: string; name: string; role: string }
export interface Album {
  id: string; name: string; shared: boolean; hasSharedLink: boolean; activityEnabled: boolean; thumbnailAssetId?: string | null; participants: Participant[];
}
export interface Activity {
  id: string; assetId: string | null; authorId: string; author: string; comment: string; createdAt: string;
}
export const uuid = (value: unknown): value is string => typeof value === 'string' && /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i.test(value);
export const eligible = (album: Album) => album.shared && album.activityEnabled && new Set(album.participants.map(user => user.id)).size > 1;

export interface ImmichApi {
  forUser?(email: string): ImmichApi;
  discoveryComplete?: boolean;
  discoveryFailures?: number;
  onProgress?: () => Promise<void>;
  albums(assetId?: string): Promise<Album[]>;
  userAlbums?(): Promise<Album[]>;
  album(id: string): Promise<Album>;
  activities(albumId: string): Promise<Activity[]>;
  commentCount(albumId: string): Promise<number>;
  createComment?(albumId: string, assetId: string | null, comment: string): Promise<void>;
  thumbnail(assetId: string, size?: 'thumbnail' | 'preview'): Promise<{ bytes: Uint8Array<ArrayBuffer>; contentType: string }>;
}
