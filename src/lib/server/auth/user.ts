import type { RequestEvent } from '@sveltejs/kit';
import { accountEmail } from './email';

// Only used after the hook has verified Access or a loopback-only local connection.
export function userId(event: RequestEvent) {
  return accountEmail(event.locals.accessIdentity?.email ?? event.locals.localEmail);
}
