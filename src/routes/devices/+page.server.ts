import { userId } from '#lib/server/auth/user.ts';
import { sessionId } from '#lib/server/push/session.ts';
import { pushStorage } from '#lib/server/push/storage.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async event => {
  const current = sessionId(event);
  return { devices: (await pushStorage.list(userId(event), event.url.origin)).map(record => ({
    id: record.id, label: record.deviceLabel ?? 'Previously enrolled browser',
    enrolledAt: record.savedAt, lastSeenAt: record.lastSeenAt ?? record.savedAt, current: record.id === current
  })) };
};
