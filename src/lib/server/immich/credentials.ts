import { mkdir, readFile, open, rename, unlink } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import lockfile from 'proper-lockfile';
import { accountEmail } from '../auth/email';
import { uuid } from './types';

export interface ImmichCredential { immichUserId: string; apiKey: string }
export function validApiKey(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 2048 && !/[\s\x00-\x1f\x7f]/.test(value);
}
export class CredentialStore {
  constructor(readonly path = join(resolve(process.env.PUSH_DATA_DIR || '.data'), 'immich-credentials.json')) {}
  async read(): Promise<Record<string, ImmichCredential>> {
    let value: Record<string, ImmichCredential>;
    try { value = JSON.parse(await readFile(this.path, 'utf8')); }
    catch (cause) { if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return {}; throw cause; }
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid credential storage.');
    for (const [email, credential] of Object.entries(value)) {
      if (email !== accountEmail(email) || !credential || !uuid(credential.immichUserId) || !validApiKey(credential.apiKey)) throw new Error('Invalid credential storage.');
    }
    return Object.fromEntries(Object.entries(value).map(([email, { immichUserId, apiKey }]) => [email, { immichUserId, apiKey }]));
  }
  async set(email: string, credential: ImmichCredential | null) {
    email = accountEmail(email);
    if (credential && (!uuid(credential.immichUserId) || !validApiKey(credential.apiKey))) throw new Error('Invalid Immich credential.');
    await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
    const release = await lockfile.lock(this.path, { realpath: false, stale: 10_000, update: 2000, retries: { retries: 30, minTimeout: 25, maxTimeout: 100 } });
    const temporary = `${this.path}.${randomUUID()}.tmp`;
    try {
      const records = await this.read();
      if (credential) records[email] = { immichUserId: credential.immichUserId, apiKey: credential.apiKey }; else delete records[email];
      const file = await open(temporary, 'wx', 0o600);
      try { await file.writeFile(JSON.stringify(records, null, 2) + '\n'); await file.sync(); } finally { await file.close(); }
      await rename(temporary, this.path);
    } finally {
      try { await unlink(temporary).catch(cause => { if (cause.code !== 'ENOENT') throw cause; }); } finally { await release(); }
    }
  }
}
