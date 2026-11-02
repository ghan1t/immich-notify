import { randomUUID } from 'node:crypto';
import type { ImmichConfig } from './config';
import { ImmichError, watchedAlbums } from './client';
import type { ImmichApi } from './types';
import { ImmichStorage } from './storage';
import { mentionedAliases } from './mentions';
import { authorizedActivity, ImmichNotFound } from './access';
import { PushService } from '../push/PushService';

export class CommentWatcher {
  private readonly holder = randomUUID();
  constructor(private readonly config: ImmichConfig, private readonly api: ImmichApi, private readonly storage = new ImmichStorage(), private readonly origin = process.env.APP_ORIGIN || 'http://localhost:5173', private readonly push = new PushService(storage)) {
    const url = new URL(origin);
    if (url.origin !== origin || !['http:', 'https:'].includes(url.protocol)) throw new Error('APP_ORIGIN must be a website origin.');
  }
  async scan(signal?: AbortSignal) {
    const source = this.config.url;
    const renew = async () => { if (!await this.storage.lease(source, this.holder)) throw new Error('Another Immich watcher is active.'); };
    await renew();
    const previousProgress = this.api.onProgress;
    this.api.onProgress = renew;
    const result = { albums: 0, baselined: 0, newActivities: 0, skipped: 0, failed: 0, mentionsCreated: 0, pushSent: 0 };
    try {
      const albums = watchedAlbums(await this.api.albums(), this.config)
        .filter(album => this.config.users.some(user => album.participants.some(person => person.id === user.immichUserId)));
      await renew();
      await this.storage.discover(source, albums, this.api.discoveryComplete !== false);
      result.failed += this.api.discoveryFailures ?? 0;
      result.albums = albums.length;
      for (const album of albums) {
        if (signal?.aborted) break;
        await renew();
        try {
          const state = (await this.storage.state(source, album.id))!;
          if (state.scannedAt !== null && Date.now() - state.scannedAt < this.config.fullScanSeconds * 1000) {
            const count = await this.api.commentCount(album.id);
            await renew();
            if (count === state.commentCount) { result.skipped++; continue; }
          }
          const activities = await this.api.activities(album.id);
          await renew();
          const recipients = new Map<string, string[]>();
          if (state.scannedAt !== null) {
            for (const activity of activities) {
              const aliases = mentionedAliases(activity.comment);
              const targets = this.config.users.filter(user => user.aliases?.some(alias => aliases.has(alias.toLowerCase())));
              if (!targets.length || await this.storage.activity(source, album.id, activity.id)) continue;
              // Only comments which could notify cause extra live membership/asset checks.
              const fresh = await this.api.album(album.id);
              await renew();
              if (!watchedAlbums([fresh], this.config).length) continue;
              if (activity.assetId && !(await this.api.albums(activity.assetId)).some(item => item.id === album.id)) continue;
              const allowed: string[] = [];
              for (const user of targets.filter(user => fresh.participants.some(person => person.id === user.immichUserId))) {
                if (this.api.forUser) {
                  try { this.api.forUser(user.email); } catch (cause) { if (cause instanceof ImmichNotFound) continue; throw cause; }
                }
                allowed.push(user.email);
              }
              recipients.set(activity.id, allowed);
            }
          }
          await renew();
          const scan = await this.storage.recordScan(source, album.id, activities, Date.now(), { origin: this.origin, recipients, album: album.name });
          if (scan.baseline) result.baselined += scan.inserted;
          result.newActivities += scan.newActivities;
          result.mentionsCreated += scan.mentionsCreated;
        } catch (error) {
          if (error instanceof ImmichError && [403, 404].includes(error.status)) await this.storage.revoke(source, album.id);
          result.failed++;
        }
      }
      // Durable jobs survive restarts and also run when every album count is unchanged.
      for (const mention of await this.storage.pendingMentions(source, this.origin)) {
        if (signal?.aborted) break;
        await renew();
        try {
          const live = await authorizedActivity(this.config, this.api, this.storage, mention.owner, mention.albumId!, mention.activityId!);
          await renew();
          const before = (await this.storage.deliveries(mention.id)).filter(item => item.state === 'accepted').length;
          const sent = await this.push.sendMention({ ...mention, author: live.activity.author, comment: live.activity.comment, album: live.album.name, assetId: live.activity.assetId });
          result.pushSent += sent.acceptedCount - before;
        } catch (cause) {
          if (cause instanceof ImmichNotFound || (cause instanceof ImmichError && [401, 403, 404].includes(cause.status))) await this.storage.cancelMention(mention.id);
          else result.failed++;
        }
      }
      return result;
    } finally { this.api.onProgress = previousProgress; await this.storage.release(source, this.holder); }
  }
}
