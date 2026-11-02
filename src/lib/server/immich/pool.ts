import { ImmichClient, ImmichError } from './client';
import { ImmichNotFound } from './access';
import type { ImmichConfig } from './config';
import type { Album, ImmichApi } from './types';

// The pool is rebuilt each polling cycle/request, so edits and removals take effect
// without restarting. No credential is ever used as another user's scoped client.
export class ImmichPool implements ImmichApi {
  private readonly clients = new Map<string, ImmichApi>();
  private readonly albumsByKey = new Map<string, Set<ImmichApi>>();
  discoveryComplete = true;
  discoveryFailures = 0;
  onProgress?: () => Promise<void>;
  constructor(config: ImmichConfig, create: (connection: { url: string; apiKey: string }) => ImmichApi = connection => new ImmichClient(connection)) {
    for (const user of config.users) if (user.apiKey) this.clients.set(user.email, create({ url: config.url, apiKey: user.apiKey }));
  }
  forUser(email: string) {
    const client = this.clients.get(email);
    if (!client) throw new ImmichNotFound();
    return client;
  }
  async albums(assetId?: string) {
    const albums = new Map<string, Album>();
    this.discoveryComplete = true; this.discoveryFailures = 0;
    if (!this.clients.size) { this.discoveryComplete = false; return []; }
    let error: unknown;
    let successful = 0;
    for (const client of this.clients.values()) {
      try {
        for (const album of await client.albums(assetId)) {
          albums.set(album.id, album);
          const providers = this.albumsByKey.get(album.id) ?? new Set();
          providers.add(client); this.albumsByKey.set(album.id, providers);
        }
        successful++;
      } catch (cause) { this.discoveryComplete = false; this.discoveryFailures++; error = cause; }
      await this.onProgress?.();
    }
    if (!successful && error) throw error;
    return [...albums.values()];
  }
  private async fromAlbum<T>(id: string, action: (client: ImmichApi) => Promise<T>) {
    const candidates = this.albumsByKey.get(id) ?? new Set(this.clients.values());
    let last: unknown = new ImmichNotFound();
    for (const client of candidates) {
      try { return await action(client); }
      catch (cause) {
        // Prefer transient errors if every candidate fails: do not turn an outage
        // into a permanent access revocation or cancel a delivery incorrectly.
        if (!(cause instanceof ImmichError && [401, 403, 404].includes(cause.status)) || last instanceof ImmichNotFound) last = cause;
      }
    }
    throw last;
  }
  album(id: string) { return this.fromAlbum(id, client => client.album(id)); }
  activities(id: string) { return this.fromAlbum(id, client => client.activities(id)); }
  commentCount(id: string) { return this.fromAlbum(id, client => client.commentCount(id)); }
  thumbnail(_id: string): ReturnType<ImmichApi['thumbnail']> { throw new Error('A user-scoped client is required for thumbnails.'); }
}
