import { readFile } from 'node:fs/promises';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join, resolve } from 'node:path';
import { accountEmail } from '../auth/email';

export interface Subscription {
  endpoint: string;
  expirationTime: number | null;
  keys: { p256dh: string; auth: string };
}
export interface StoredSubscription {
  id: string;
  origin: string;
  subscription: Subscription;
  savedAt: string;
  owner: string;
  deviceLabel?: string;
  lastSeenAt?: string;
}
interface PushConfig {
  publicKey: string;
  privateKey: string;
  subject: string;
}

export interface Mention {
  id: string; owner: string; origin: string; author: string; comment: string; album: string;
  createdAt: string; readAt: string | null;
  source?: string | null; albumId?: string | null; activityId?: string | null; assetId?: string | null;
}
interface Delivery {
  mentionId: string; deviceId: string; origin: string; attempts: number;
  state: 'pending' | 'accepted' | 'expired' | 'failed'; nextAttemptAt: number;
  providerStatus: number | null;
}

export class PushStorage {
  constructor(readonly directory = resolve(process.env.PUSH_DATA_DIR || '.data')) {}

  async config(): Promise<PushConfig> {
    try { return JSON.parse(await readFile(join(this.directory, 'push-config.json'), 'utf8')); }
    catch { throw new Error('Provision persistent VAPID configuration before starting the server.'); }
  }

  // Each operation has a short-lived connection. Transactions also serialize other processes.
  protected database<T>(action: (db: DatabaseSync) => T): T {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const path = join(this.directory, 'immich-notify.sqlite');
    try { closeSync(openSync(path, 'wx', 0o600)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    const db = new DatabaseSync(path, { timeout: 5000 });
    try {
      db.exec('PRAGMA foreign_keys = ON; BEGIN IMMEDIATE');
      const version = (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
      if (version !== 0 && version !== 3) throw new Error('Unsupported database schema. This pre-release app does not migrate older databases.');
      if (version === 0) {
        db.exec(`
          CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT, updated_at TEXT NOT NULL);
          CREATE TABLE subscriptions (
            id TEXT NOT NULL, origin TEXT NOT NULL, owner TEXT NOT NULL REFERENCES users(id),
            endpoint TEXT NOT NULL UNIQUE, record TEXT NOT NULL, PRIMARY KEY(id, origin)
          );
          CREATE INDEX subscriptions_owner ON subscriptions(owner, origin);
          CREATE TABLE mentions (
            id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES users(id), origin TEXT NOT NULL,
            author TEXT NOT NULL, comment TEXT NOT NULL, album TEXT NOT NULL, createdAt TEXT NOT NULL, readAt TEXT,
            source TEXT, albumId TEXT, activityId TEXT, assetId TEXT
          );
          CREATE INDEX mentions_inbox ON mentions(owner, origin, createdAt DESC);
          CREATE TABLE deliveries (
            mentionId TEXT NOT NULL REFERENCES mentions(id), deviceId TEXT NOT NULL, origin TEXT NOT NULL,
            attempts INTEGER NOT NULL DEFAULT 0, state TEXT NOT NULL DEFAULT 'pending',
            nextAttemptAt INTEGER NOT NULL DEFAULT 0, providerStatus INTEGER,
            PRIMARY KEY(mentionId, deviceId, origin)
          );
        `);
        db.exec(`
          CREATE TABLE immich_albums (
            source TEXT NOT NULL, id TEXT NOT NULL, record TEXT NOT NULL,
            visible INTEGER NOT NULL DEFAULT 1, scannedAt INTEGER, commentCount INTEGER,
            PRIMARY KEY(source, id)
          );
          CREATE TABLE immich_activities (
            source TEXT NOT NULL, albumId TEXT NOT NULL, id TEXT NOT NULL,
            record TEXT NOT NULL, baseline INTEGER NOT NULL, present INTEGER NOT NULL DEFAULT 1,
            firstSeenAt TEXT NOT NULL, PRIMARY KEY(source, albumId, id)
          );
          CREATE TABLE worker_leases (resource TEXT PRIMARY KEY, holder TEXT NOT NULL, expiresAt INTEGER NOT NULL);
          CREATE UNIQUE INDEX mention_activity_recipient ON mentions(source, albumId, activityId, owner);
          PRAGMA user_version = 3;
        `);
      }
      const result = action(db);
      db.exec('COMMIT');
      return result;
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* BEGIN may have failed (e.g. busy database). */ }
      throw error;
    }
    finally { db.close(); }
  }

  async user(owner: string) {
    owner = accountEmail(owner);
    this.database(db => db.prepare(`INSERT INTO users VALUES (?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET email=excluded.email, updated_at=excluded.updated_at`).run(owner, owner, new Date().toISOString()));
  }

  async get(id: string, origin: string) {
    return this.database(db => {
      const row = db.prepare('SELECT record FROM subscriptions WHERE id=? AND origin=?').get(id, origin);
      return row ? JSON.parse(row.record as string) as StoredSubscription : undefined;
    });
  }

  async list(owner: string, origin: string): Promise<StoredSubscription[]> {
    return this.database(db => db.prepare('SELECT record FROM subscriptions WHERE owner=? AND origin=?').all(owner, origin)
      .map(row => JSON.parse(row.record as string)));
  }

  async save(item: StoredSubscription) {
    this.database(db => {
      const owner = accountEmail(item.owner);
      db.prepare('INSERT OR IGNORE INTO users VALUES (?, ?, ?)').run(owner, owner, item.savedAt);
      const previous = db.prepare('SELECT owner, record FROM subscriptions WHERE id=? AND origin=?').get(item.id, item.origin);
      if (previous && previous.owner !== owner) throw new Error('Device belongs to another identity.');
      const record = { ...item, owner, savedAt: previous ? JSON.parse(previous.record as string).savedAt : item.savedAt };
      db.prepare(`INSERT INTO subscriptions VALUES (?, ?, ?, ?, ?) ON CONFLICT(id, origin)
        DO UPDATE SET endpoint=excluded.endpoint, record=excluded.record`).run(item.id, item.origin, owner, item.subscription.endpoint, JSON.stringify(record));
    });
  }

  async remove(id: string, origin: string, endpoint?: string) {
    this.database(db => {
      const removed = endpoint
        ? db.prepare('DELETE FROM subscriptions WHERE id=? AND origin=? AND endpoint=?').run(id, origin, endpoint)
        : db.prepare('DELETE FROM subscriptions WHERE id=? AND origin=?').run(id, origin);
      if (!removed.changes) return;
      db.prepare("UPDATE deliveries SET state='expired' WHERE deviceId=? AND origin=? AND state='pending'").run(id, origin);
    });
  }

  async removeOwned(id: string, owner: string, origin: string) {
    return this.database(db => {
      const removed = db.prepare('DELETE FROM subscriptions WHERE id=? AND owner=? AND origin=?').run(id, owner, origin);
      if (removed.changes) db.prepare("UPDATE deliveries SET state='expired' WHERE deviceId=? AND origin=? AND state='pending'").run(id, origin);
      return removed.changes > 0;
    });
  }


  async inbox(owner: string, origin: string): Promise<Mention[]> {
    return this.database(db => db.prepare('SELECT * FROM mentions WHERE owner=? AND origin=? ORDER BY createdAt DESC, id DESC LIMIT 100').all(owner, origin) as unknown as Mention[]);
  }

  async mention(id: string, owner: string, origin: string): Promise<Mention | undefined> {
    return this.database(db => db.prepare('SELECT * FROM mentions WHERE id=? AND owner=? AND origin=?').get(id, owner, origin) as unknown as Mention | undefined);
  }

  async markRead(id: string, owner: string, origin: string) {
    return this.database(db => db.prepare('UPDATE mentions SET readAt=COALESCE(readAt, ?) WHERE id=? AND owner=? AND origin=?')
      .run(new Date().toISOString(), id, owner, origin).changes > 0);
  }

  async deliveries(id: string): Promise<Delivery[]> {
    return this.database(db => db.prepare('SELECT * FROM deliveries WHERE mentionId=?').all(id) as unknown as Delivery[]);
  }

  async claimDelivery(mentionId: string, deviceId: string, origin: string, now: number) {
    return this.database(db => {
      db.prepare("UPDATE deliveries SET state='failed' WHERE mentionId=? AND deviceId=? AND origin=? AND state='pending' AND attempts>=3 AND nextAttemptAt<=?").run(mentionId, deviceId, origin, now);
      return db.prepare(`UPDATE deliveries SET attempts=attempts+1, nextAttemptAt=?
      WHERE mentionId=? AND deviceId=? AND origin=? AND state='pending' AND attempts<3 AND nextAttemptAt<=?`)
      .run(now + 60_000, mentionId, deviceId, origin, now).changes > 0;
    });
  }

  async finishDelivery(delivery: Delivery, status: number | null, now: number, retryAfter = 0) {
    const transient = status === null || status === 408 || status === 429 || status >= 500;
    const state = status !== null && status >= 200 && status < 300 ? 'accepted'
      : status === 404 || status === 410 ? 'expired' : transient && delivery.attempts < 3 ? 'pending' : 'failed';
    this.database(db => db.prepare('UPDATE deliveries SET state=?, providerStatus=?, nextAttemptAt=? WHERE mentionId=? AND deviceId=? AND origin=? AND attempts=? AND (state=\'pending\' OR (state=\'expired\' AND ?=\'expired\'))')
      .run(state, status, now + Math.max(10_000 * 2 ** (delivery.attempts - 1), retryAfter), delivery.mentionId, delivery.deviceId, delivery.origin, delivery.attempts, state));
  }
}

export const pushStorage = new PushStorage();
