import { randomUUID } from 'node:crypto';
import { PushStorage, type Mention } from '../../src/lib/server/push/storage';
import { accountEmail } from '../../src/lib/server/auth/email';

// Synthetic inbox creation is test support, never part of the runtime app.
export class TestPushStorage extends PushStorage {
  async createMention(owner: string, origin: string, content: { author: string; comment: string; album: string }, now = Date.now()) {
    owner = accountEmail(owner);
    return this.database(db => {
      db.prepare('INSERT OR IGNORE INTO users VALUES (?, ?, ?)').run(owner, owner, new Date(now).toISOString());
      const mention: Mention = { author: content.author, comment: content.comment, album: content.album,
        id: randomUUID(), owner, origin, createdAt: new Date(now).toISOString(), readAt: null };
      db.prepare('INSERT INTO mentions (id,owner,origin,author,comment,album,createdAt,readAt) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)').run(mention.id, owner, origin, mention.author, mention.comment, mention.album, mention.createdAt);
      db.prepare(`INSERT INTO deliveries (mentionId, deviceId, origin)
        SELECT ?, id, origin FROM subscriptions WHERE owner=? AND origin=?`).run(mention.id, owner, origin);
      return mention;
    });
  }

}
