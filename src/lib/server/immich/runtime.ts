import { IMMICH_URL, IMMICH_CONFIG_FILE, IMMICH_POLL_INTERVAL_SECONDS, IMMICH_FULL_SCAN_INTERVAL_SECONDS } from '$app/env/private';
import { error } from '@sveltejs/kit';
import { ImmichError } from './client';
import { ImmichPool } from './pool';
import { CredentialStore } from './credentials';
import { immichConfig } from './config';
import { ImmichNotFound } from './access';
import { ImmichSettingsStore, settingsPath } from './settings';
import { ImmichStorage } from './storage';

export const immichEnvironment = () => ({ ...process.env, IMMICH_URL, IMMICH_CONFIG_FILE, IMMICH_POLL_INTERVAL_SECONDS, IMMICH_FULL_SCAN_INTERVAL_SECONDS });
export const mappingStore = () => new ImmichSettingsStore(settingsPath(immichEnvironment()));
export const credentialStore = () => new CredentialStore();

export async function immichRuntime() {
  try {
    const config = await immichConfig(immichEnvironment());
    return config ? { config, api: new ImmichPool(config), storage: new ImmichStorage() } : null;
  } catch { error(503, 'Immich configuration is invalid. Check the server configuration.'); }
}
export function upstreamError(cause: unknown): never {
  if (cause instanceof ImmichNotFound || (cause instanceof ImmichError && [401, 403, 404].includes(cause.status))) error(404, 'Immich activity not found or no longer accessible.');
  error(503, 'Immich is unavailable. Try again later.');
}
