import { PushStorage, type Mention } from '../push/storage';
import { randomUUID } from 'node:crypto';
import type { Activity, Album } from './types';

interface AlbumState { album: Album; scannedAt: number | null; commentCount: number | null }
interface RecordedActivity extends Activity { baseline: boolean; firstSeenAt: string }

export class ImmichStorage extends PushStorage {
  async lease(source: string, holder: string, now = Date.now()) {
    return this.database(db => db.prepare(`INSERT INTO worker_leases VALUES (?, ?, ?) ON CONFLICT(resource)
      DO UPDATE SET holder=excluded.holder, expiresAt=excluded.expiresAt WHERE holder=excluded.holder OR expiresAt<=?`)
      .run('immich:' + source, holder, now + 60_000, now).changes > 0);
  }
  async release(source: string, holder: string) {
    this.database(db => db.prepare('DELETE FROM worker_leases WHERE resource=? AND holder=?').run('immich:' + source, holder));
  }
  async discover(source: string, albums: Album[], complete = true) {
    this.database(db => {
      const ids = new Set(albums.map(album => album.id));
      for (const row of complete ? db.prepare('SELECT id FROM immich_albums WHERE source=? AND visible=1').all(source) : []) {
        if (!ids.has(row.id as string)) db.prepare('UPDATE immich_albums SET visible=0, scannedAt=NULL, commentCount=NULL WHERE source=? AND id=?').run(source, row.id as string);
      }
      for (const album of albums) db.prepare(`INSERT INTO immich_albums (source,id,record) VALUES (?,?,?)
        ON CONFLICT(source,id) DO UPDATE SET record=excluded.record, visible=1`).run(source, album.id, JSON.stringify(album));
    });
  }
  async state(source: string, albumId: string): Promise<AlbumState | undefined> {
    return this.database(db => {
      const row = db.prepare('SELECT * FROM immich_albums WHERE source=? AND id=? AND visible=1').get(source, albumId);
      return row ? { album: JSON.parse(row.record as string), scannedAt: row.scannedAt as number | null, commentCount: row.commentCount as number | null } : undefined;
    });
  }
  async revoke(source: string, albumId: string) {
    this.database(db => db.prepare('UPDATE immich_albums SET visible=0, scannedAt=NULL, commentCount=NULL WHERE source=? AND id=?').run(source, albumId));
  }
  async recordScan(source: string, albumId: string, activities: Activity[], now = Date.now(), notification?: { origin: string; recipients: Map<string, string[]>; album: string }) {
    return this.database(db => {
      const album = db.prepare('SELECT scannedAt FROM immich_albums WHERE source=? AND id=? AND visible=1').get(source, albumId);
      if (!album) throw new Error('Album is no longer watched.');
      const baseline = album.scannedAt === null;
      let inserted = 0;
      let mentionsCreated = 0;
      db.prepare('UPDATE immich_activities SET present=0 WHERE source=? AND albumId=?').run(source, albumId);
      for (const activity of activities) {
        const result = db.prepare(`INSERT INTO immich_activities VALUES (?,?,?,?,?,1,?)
          ON CONFLICT(source,albumId,id) DO NOTHING`).run(source, albumId, activity.id, JSON.stringify(activity), baseline ? 1 : 0, new Date(now).toISOString());
        inserted += Number(result.changes);
        if (result.changes && !baseline && notification) {
          for (const owner of notification.recipients.get(activity.id) ?? []) {
            if (!db.prepare('SELECT id FROM users WHERE id=?').get(owner)) continue;
            const mentionId = randomUUID();
            const created = db.prepare(`INSERT INTO mentions (id,owner,origin,author,comment,album,createdAt,source,albumId,activityId,assetId)
              VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(source,albumId,activityId,owner) DO NOTHING`)
              .run(mentionId, owner, notification.origin, activity.author, activity.comment, notification.album, activity.createdAt, source, albumId, activity.id, activity.assetId);
            if (created.changes) {
              mentionsCreated++;
              db.prepare(`INSERT INTO deliveries (mentionId,deviceId,origin) SELECT ?,id,origin FROM subscriptions WHERE owner=? AND origin=?`).run(mentionId, owner, notification.origin);
            }
          }
        }
        db.prepare('UPDATE immich_activities SET present=1, record=? WHERE source=? AND albumId=? AND id=?').run(JSON.stringify(activity), source, albumId, activity.id);
      }
      db.prepare('UPDATE immich_albums SET scannedAt=?, commentCount=? WHERE source=? AND id=?').run(now, activities.length, source, albumId);
      return { baseline, inserted, newActivities: baseline ? 0 : inserted, mentionsCreated };
    });
  }
  async pendingMentions(source: string, origin: string, now = Date.now()): Promise<Mention[]> {
    return this.database(db => db.prepare(`SELECT DISTINCT m.* FROM mentions m JOIN deliveries d ON d.mentionId=m.id
      WHERE m.source=? AND m.origin=? AND d.state='pending' AND d.nextAttemptAt<=? LIMIT 100`).all(source, origin, now) as unknown as Mention[]);
  }
  async cancelMention(id: string) {
    this.database(db => db.prepare("UPDATE deliveries SET state='failed' WHERE mentionId=? AND state='pending'").run(id));
  }
  async activities(source: string, albumId: string): Promise<RecordedActivity[]> {
    return this.database(db => db.prepare('SELECT record, baseline, firstSeenAt FROM immich_activities WHERE source=? AND albumId=? AND present=1 ORDER BY firstSeenAt DESC, id LIMIT 100')
      .all(source, albumId).map(row => ({ ...JSON.parse(row.record as string), baseline: !!row.baseline, firstSeenAt: row.firstSeenAt as string })));
  }
  async activity(source: string, albumId: string, id: string): Promise<RecordedActivity | undefined> {
    return this.database(db => {
      const row = db.prepare('SELECT record, baseline, firstSeenAt FROM immich_activities WHERE source=? AND albumId=? AND id=? AND present=1').get(source, albumId, id);
      return row ? { ...JSON.parse(row.record as string), baseline: !!row.baseline, firstSeenAt: row.firstSeenAt as string } : undefined;
    });
  }
}
