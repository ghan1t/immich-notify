// Accept only our exact same-origin mention routes; never trust a payload URL.
const mentionPath = /^\/mentions\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const thumbnailPath = /^\/api\/mentions\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/thumbnail$/;
function landing(value: unknown) {
  return typeof value === 'string' && mentionPath.test(value) ? value : '/';
}
export function notificationContent(input: unknown, origin: string) {
  const payload = input && typeof input === 'object' ? input as Record<string, unknown> : {};
  return {
    title: typeof payload.title === 'string' && payload.title ? payload.title : 'immich notify',
    options: {
      body: typeof payload.body === 'string' && payload.body ? payload.body : 'You have a new mention.',
      ...(typeof payload.image === 'string' && thumbnailPath.test(payload.image)
        ? { image: new URL(payload.image, origin).href } : {}),
      data: {
        url: landing(payload.url),
        sentAt: typeof payload.sentAt === 'string' ? payload.sentAt : null
      }
    }
  };
}

export function notificationTarget(input: unknown, origin: string) {
  const data = input && typeof input === 'object' ? input as Record<string, unknown> : {};
  const target = new URL(landing(data.url), origin);
  target.searchParams.set('from', 'notification');
  if (typeof data.sentAt === 'string') target.searchParams.set('sentAt', data.sentAt);
  return target;
}
