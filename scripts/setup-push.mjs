/**
 * Provision the application's persistent Web Push identity.
 * Used by `npm run push:setup` and the container entrypoint, not a test sender.
 * PUSH_DATA_DIR chooses the storage directory. On first creation, VAPID_SUBJECT
 * must contain the operator's mailto: contact or HTTPS contact URL.
 * Existing configuration is left untouched so browser enrollments keep working.
 */
import { generateKeyPairSync } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';

const directory = resolve(process.env.PUSH_DATA_DIR || '.data');
await mkdir(directory, { recursive: true, mode: 0o700 });
// Files are private and exclusive creation prevents accidentally replacing keys.
const path = join(directory, 'push-config.json');
try {
  await readFile(path);
  console.log('Existing VAPID configuration retained. Keys were not changed.');
} catch (error) {
  if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'ENOENT') throw error;
  const subject = process.env.VAPID_SUBJECT?.trim();
  let contact;
  try { contact = new URL(subject || ''); } catch { /* Report a clear setup error below. */ }
  if (!subject || !contact || !['mailto:', 'https:'].includes(contact.protocol) || (contact.protocol === 'mailto:' && !contact.pathname.includes('@'))) {
    throw new Error('Set VAPID_SUBJECT to your mailto: contact or HTTPS contact URL before provisioning keys.');
  }
  // P-256 public/private keys authenticate sends to browser push providers.
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = privateKey.export({ format: 'jwk' });
  if (!jwk.x || !jwk.y || !jwk.d) throw new Error('Could not generate VAPID keys');
  await writeFile(path, JSON.stringify({
    subject,
    publicKey: Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]).toString('base64url'),
    privateKey: jwk.d
  }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  console.log('Persistent VAPID keys created in ' + path + '. Keep this file across restarts.');
}
