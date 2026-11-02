import { mkdir, readFile, open, rename, unlink } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import lockfile from 'proper-lockfile';
import { uuid } from './types';
import { parseAliases } from './mentions';
import { accountEmail } from '../auth/email';

export interface MappingUser {
  email: string;
  immichUserId: string | null;
  aliases?: string[];
}
interface ImmichSettings { users: MappingUser[]; albumIds?: string[] }
export const settingsPath = (env: NodeJS.ProcessEnv = process.env) => resolve(env.IMMICH_CONFIG_FILE || join(resolve(env.PUSH_DATA_DIR || '.data'), 'immich-config.json'));

function parseSettings(value: unknown): ImmichSettings {
  const data = value as ImmichSettings;
  if (!data || typeof data !== 'object' || Array.isArray(data) || !Array.isArray(data.users)) throw new Error('Invalid Immich settings.');
  const users = data.users.map(user => {
    if (!user || (user.immichUserId != null && !uuid(user.immichUserId))) throw new Error('Invalid user mapping.');
    return { email: accountEmail(user.email), immichUserId: user.immichUserId?.toLowerCase() ?? null, ...(user.aliases !== undefined ? { aliases: parseAliases(user.aliases) } : {}) };
  });
  if (new Set(users.map(user => user.email)).size !== users.length) throw new Error('Duplicate app identity.');
  const aliases = users.flatMap(user => user.aliases ?? []).map(alias => alias.toLowerCase());
  if (new Set(aliases).size !== aliases.length) throw new Error('Mention aliases must be unique across users.');
  if (data.albumIds !== undefined && (!Array.isArray(data.albumIds) || !data.albumIds.every(uuid))) throw new Error('Invalid album allowlist.');
  // Only mapping fields and the album allowlist are written to this file.
  return { users, ...(data.albumIds ? { albumIds: data.albumIds } : {}) };
}
export class MappingNotFound extends Error {}
export class AliasConflict extends Error {}
export class ImmichSettingsStore {
  constructor(readonly path = settingsPath()) {}
  async read(): Promise<ImmichSettings> {
    try { return parseSettings(JSON.parse(await readFile(this.path, 'utf8'))); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { users: [] }; throw error; }
  }
  private async change(mutate: (settings: ImmichSettings) => boolean) {
    await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
    const release = await lockfile.lock(this.path, { realpath: false, stale: 10_000, update: 2000, retries: { retries: 30, minTimeout: 25, maxTimeout: 100 } });
    let temporary: string | undefined;
    try {
      let raw: unknown;
      try { raw = JSON.parse(await readFile(this.path, 'utf8')); }
      catch (cause) { if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') throw cause; raw = { users: [] }; }
      const settings = parseSettings(raw);
      const changed = mutate(settings);
      // Keep the persisted JSON restricted to the supported settings fields.
      if (!changed && JSON.stringify(settings) === JSON.stringify(raw)) return;
      const output = parseSettings(settings);
      temporary = `${this.path}.${randomUUID()}.tmp`;
      const file = await open(temporary, 'wx', 0o600);
      try { await file.writeFile(JSON.stringify(output, null, 2) + '\n'); await file.sync(); }
      finally { await file.close(); }
      await rename(temporary, this.path);
    } finally {
      try { if (temporary) await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
      finally { await release(); }
    }
  }
  async register(identity: { email: string }) {
    const email = accountEmail(identity.email);
    await this.change(settings => {
      if (settings.users.some(user => user.email === email)) return false;
      settings.users.push({ email, immichUserId: null }); return true;
    });
  }
  async setMapping(email: string, immichUserId: string | null, aliases?: string[]) {
    email = accountEmail(email);
    if (immichUserId !== null && !uuid(immichUserId)) throw new Error('Enter a valid Immich user ID.');
    await this.change(settings => {
      const user = settings.users.find(user => user.email === email);
      if (!user) throw new MappingNotFound();
      if (aliases !== undefined) {
        const normalized = parseAliases(aliases).map(alias => alias.toLowerCase());
        if (settings.users.some(other => other.email !== email && other.aliases?.some(alias => normalized.includes(alias.toLowerCase())))) throw new AliasConflict('An alias is already assigned to another user.');
      }
      user.immichUserId = immichUserId?.toLowerCase() ?? null;
      if (aliases !== undefined) user.aliases = parseAliases(aliases);
      return true;
    });
  }
}
