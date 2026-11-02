import { accountEmail } from './email';
import type { MappingUser } from '../immich/settings';

// Local mode substitutes only the authenticated email. All downstream account,
// mapping, membership and media checks are shared with hosted mode.
export function localUser(users: MappingUser[], cookie?: string) {
  if (!users.length) throw new Error('Add at least one user to immich-config.json before using local mode.');
  const email = cookie === undefined ? users[0].email : accountEmail(cookie);
  if (!users.some(user => user.email === email)) throw new Error('The selected local user is no longer configured.');
  return email;
}
