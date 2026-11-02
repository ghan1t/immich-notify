// Use Immich's verified mobile routes, with the user's server as browser fallback.
export function immichLink(webUrl: string, userAgent: string) {
  if (!/Android/i.test(userAgent)) return webUrl;
  const path = new URL(webUrl).pathname;
  const asset = path.match(/\/photos\/([a-f\d-]+)$/i);
  const album = path.match(/^\/albums\/([a-f\d-]+)$/i);
  if (!asset && !album) return webUrl;
  const mobilePath = asset ? `/photos/${asset[1]}` : `/albums/${album![1]}`;
  return `intent://my.immich.app${mobilePath}#Intent;scheme=https;package=app.alextran.immich;S.browser_fallback_url=${encodeURIComponent(webUrl)};end`;
}
