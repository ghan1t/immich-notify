import { buildPushPayload } from '@block65/webcrypto-web-push';
import { PushStorage, pushStorage, type StoredSubscription, type Mention } from './storage';

export function pushTtlSeconds(environment: NodeJS.ProcessEnv = process.env) {
  const value = environment.PUSH_TTL_SECONDS?.trim();
  const ttl = value && /^\d+$/.test(value) ? Number(value) : NaN;
  return Number.isSafeInteger(ttl) && ttl >= 0 ? ttl : 86_400;
}

export function mentionPushPayload(mention: Mention) {
  return {
    title: `${mention.author.slice(0, 100)} mentioned you`,
    body: [...mention.comment].slice(0, 400).join(''),
    mentionId: mention.id,
    // The authenticated proxy fetches a live preview; image bytes are not in the push.
    image: mention.assetId ? `/api/mentions/${mention.id}/thumbnail` : undefined,
    url: `/mentions/${mention.id}`,
    sentAt: new Date().toISOString()
  };
}

export class PushService {
  constructor(private storage: PushStorage = pushStorage, private request: typeof fetch = fetch) {}

  private async send(record: StoredSubscription, mention: Mention) {
    const config = await this.storage.config();
    const data = JSON.stringify(mentionPushPayload(mention));
    if (Buffer.byteLength(data, 'utf8') > 3993) throw new Error('Push payload is too large.');
    const payload = await buildPushPayload({ data, options: { ttl: pushTtlSeconds(), urgency: 'high' } }, record.subscription, config);
    const response = await this.request(record.subscription.endpoint, {
      ...payload, redirect: 'error', signal: AbortSignal.timeout(15_000)
    });
    await response.body?.cancel();
    const expired = response.status === 404 || response.status === 410;
    if (expired) await this.storage.remove(record.id, record.origin, record.subscription.endpoint);
    const retry = response.headers.get('retry-after');
    const retryAfter = retry && /^\d+$/.test(retry) ? Number(retry) * 1000 : retry ? Math.max(0, Date.parse(retry) - Date.now()) || 0 : 0;
    return { providerStatus: response.status, retryAfter };
  }

  // The mention and all device jobs exist before making any network request.
  async sendMention(mention: Mention, now = Date.now()) {
    for (const delivery of await this.storage.deliveries(mention.id)) {
      if (!await this.storage.claimDelivery(mention.id, delivery.deviceId, delivery.origin, now)) continue;
      const record = await this.storage.get(delivery.deviceId, delivery.origin);
      const attempt = { ...delivery, attempts: delivery.attempts + 1 };
      if (!record || record.owner !== mention.owner) {
        await this.storage.finishDelivery(attempt, 410, now); continue;
      }
      try {
        const result = await this.send(record, mention);
        await this.storage.finishDelivery(attempt, result.providerStatus, Math.max(now, Date.now()), result.retryAfter);
      } catch { await this.storage.finishDelivery(attempt, null, Math.max(now, Date.now())); }
    }
    const deliveries = await this.storage.deliveries(mention.id);
    const accepted = deliveries.filter(item => item.state === 'accepted').length;
    return {
      mentionId: mention.id, accepted: accepted > 0, acceptedCount: accepted, deviceCount: deliveries.length,
      pendingCount: deliveries.filter(item => item.state === 'pending').length, displayConfirmed: false,
      message: `Mention saved to your inbox. ${accepted} of ${deliveries.length} push providers accepted it.`,
      deliveries: deliveries.map(({ state, attempts, nextAttemptAt, providerStatus }) => ({ state, attempts, nextAttemptAt, providerStatus }))
    };
  }
}
