import { ImmichSettingsStore, settingsPath } from './settings';
import { uuid } from './types';
import { parseAliases } from './mentions';
import { accountEmail } from '../auth/email';
import { CredentialStore, validApiKey } from './credentials';
import { join, resolve } from 'node:path';

export interface ImmichConfig {
  url: string;
  users: { email: string; immichUserId: string; apiKey?: string; aliases?: string[] }[];
  albumIds?: string[]; intervalSeconds: number; fullScanSeconds: number;
}
export function parseConfig(value: unknown): ImmichConfig {
  const config = value as ImmichConfig;
  const url = new URL(config.url);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || !['', '/', '/api', '/api/'].includes(url.pathname)) throw new Error('Use an Immich LAN base URL, optionally ending in /api.');
  if (!Array.isArray(config.users) || config.users.some(user => !uuid(user.immichUserId))) throw new Error('Configure explicit email to Immich-user mappings.');
  const emails = config.users.map(user => accountEmail(user.email));
  if (new Set(emails).size !== emails.length) throw new Error('Configure unique email to Immich-user mappings.');
  if (config.albumIds !== undefined && (!Array.isArray(config.albumIds) || !config.albumIds.every(uuid))) throw new Error('albumIds must contain UUIDs.');
  const intervalSeconds = config.intervalSeconds ?? 300;
  const fullScanSeconds = config.fullScanSeconds ?? 3600;
  if (!Number.isInteger(intervalSeconds) || intervalSeconds < 10 || intervalSeconds > 3600 || !Number.isInteger(fullScanSeconds) || fullScanSeconds < intervalSeconds || fullScanSeconds > 86400) throw new Error('Invalid polling intervals.');
  if (config.users.some(user => user.apiKey !== undefined && !validApiKey(user.apiKey))) throw new Error('Invalid Immich API key.');
  const users = config.users.map(user => ({ ...user, email: accountEmail(user.email), ...(user.aliases !== undefined ? { aliases: parseAliases(user.aliases) } : {}) }));
  const aliases = users.flatMap(user => user.aliases ?? []).map(alias => alias.toLowerCase());
  if (new Set(aliases).size !== aliases.length) throw new Error('Mention aliases must be unique across users.');
  return { url: url.origin + '/api/', users, albumIds: config.albumIds, intervalSeconds, fullScanSeconds };
}
export async function immichConfig(environment: NodeJS.ProcessEnv = process.env): Promise<ImmichConfig | null> {
  const settings = await new ImmichSettingsStore(settingsPath(environment)).read();
  if (!environment.IMMICH_URL) return null;
  const credentials = await new CredentialStore(join(resolve(environment.PUSH_DATA_DIR || '.data'), 'immich-credentials.json')).read();
  const config = parseConfig({
    ...settings,
    users: settings.users.filter((user): user is typeof user & { immichUserId: string } => user.immichUserId !== null),
    url: environment.IMMICH_URL,
    intervalSeconds: Number(environment.IMMICH_POLL_INTERVAL_SECONDS ?? '300'),
    fullScanSeconds: Number(environment.IMMICH_FULL_SCAN_INTERVAL_SECONDS ?? '3600')
  });
  config.users = config.users.map(user => {
    const credential = credentials[user.email];
    return credential?.immichUserId === user.immichUserId ? { ...user, apiKey: credential.apiKey } : user;
  });
  return config;
}
