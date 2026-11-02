import type { ImmichApi } from './types';

// A conservative delivery budget, separate from the encrypted push payload size.
export const notificationImageLimit = 1_000_000;

export async function notificationImage(api: Pick<ImmichApi, 'thumbnail'>, assetId: string) {
  const preview = await api.thumbnail(assetId, 'preview');
  if (preview.bytes.byteLength <= notificationImageLimit) return preview;
  const thumbnail = await api.thumbnail(assetId, 'thumbnail');
  if (thumbnail.bytes.byteLength > notificationImageLimit) throw new Error('Notification image exceeds the delivery budget.');
  return thumbnail;
}
