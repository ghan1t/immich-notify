import { createHash } from 'node:crypto';
import type { AccessIdentity } from './access';

export function deviceStorageId(device: string, identity?: AccessIdentity) {
  return identity ? createHash('sha256').update(JSON.stringify([identity.issuer, identity.subject, device])).digest('base64url') : device;
}
