import { type AlbumResponseDto, type ActivityResponseDto, type UserResponseDto, UserAvatarColor, AlbumUserRole, ReactionType } from '@immich/sdk';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';

export const ids = {
  owner: '11111111-1111-4111-8111-111111111111', alice: '22222222-2222-4222-8222-222222222222', bob: '33333333-3333-4333-8333-333333333333',
  album: '44444444-4444-4444-8444-444444444444', secondAlbum: '55555555-5555-4555-8555-555555555555',
  asset: '66666666-6666-4666-8666-666666666666', albumComment: '77777777-7777-4777-8777-777777777777', photoComment: '88888888-8888-4888-8888-888888888888'
};
export const fixtureKey = 'local-fixture-only-not-an-immich-secret';
export const ownerFixtureKey = 'local-owner-fixture-only-not-a-secret';
function rawUser(id: string, name: string): UserResponseDto {
  return { id, name, email: `${name.toLowerCase()}@example.test`, avatarColor: UserAvatarColor.Primary, profileChangedAt: '2026-10-23T10:00:00.000Z', profileImagePath: '' };
}
export function rawAlbum(id: string = ids.album): AlbumResponseDto {
  return { id, albumName: id === ids.album ? 'Local shared mountains' : 'Same photo, another album',
    albumUsers: [
      { user: rawUser(ids.owner, 'Owner'), role: AlbumUserRole.Owner },
      { user: rawUser(ids.alice, 'Alice'), role: AlbumUserRole.Viewer }
    ],
    shared: true, isActivityEnabled: true, hasSharedLink: false, assetCount: 1, albumThumbnailAssetId: ids.asset, description: '', createdAt: '2026-10-23T10:00:00.000Z', updatedAt: '2026-10-23T10:00:00.000Z' };
}
export function rawActivity(id: string = randomUUID(), assetId: string | null = ids.asset): ActivityResponseDto {
  return { id, assetId, user: rawUser(ids.owner, 'Owner'), type: ReactionType.Comment, comment: '@Alice look at this view!', createdAt: new Date().toISOString() };
}
export async function createImmichFixture(port = 0) {
  const albums = [rawAlbum(), rawAlbum(ids.secondAlbum),
    { ...rawAlbum(randomUUID()), albumName: 'Private album', shared: false, albumUsers: [{ user: rawUser(ids.alice, 'Alice'), role: AlbumUserRole.Owner }] },
    { ...rawAlbum(randomUUID()), albumName: 'Link only', hasSharedLink: true, albumUsers: rawAlbum().albumUsers.slice(0, 1) },
    { ...rawAlbum(randomUUID()), albumName: 'Activity disabled', isActivityEnabled: false }];
  const comments = new Map([
    [ids.album, [rawActivity(ids.albumComment, null), rawActivity(ids.photoComment)]],
    [ids.secondAlbum, [rawActivity(ids.photoComment)]]
  ]);
  const state = { reachable: true, keyValid: true, member: true, assetPresent: true, failedAlbum: '', deniedPath: '', writeDenied: false, calls: [] as string[], writes: [] as { albumId: string; assetId?: string; comment: string; key: string }[], albums, comments };
  const withCurrentMembers = (album: AlbumResponseDto) => ({
    ...album,
    albumUsers: state.member ? album.albumUsers : album.albumUsers.filter(entry => entry.role === AlbumUserRole.Owner)
  });
  const image = await readFile(new URL('./photo.jpg', import.meta.url));
  const server = createServer((request, response) => {
    state.calls.push(`${request.method} ${request.url}`);
    const send = (status: number, body: unknown) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(body)); };
    if (!state.reachable) return send(503, {});
    if (!state.keyValid || ![fixtureKey, ownerFixtureKey].includes(request.headers['x-api-key'] as string)) return send(401, {});
    const url = new URL(request.url!, 'http://localhost');
    if (url.pathname === state.deniedPath) return send(403, {});
    if (request.method === 'POST' && url.pathname === '/api/activities') {
      if (state.writeDenied) return send(403, {});
      let body = '';
      request.on('data', chunk => { body += chunk; });
      request.on('end', () => {
        const value = JSON.parse(body);
        if (!state.member) return send(403, {});
        state.writes.push({ ...value, key: request.headers['x-api-key'] as string });
        const activity = { ...rawActivity(undefined, value.assetId ?? null), comment: value.comment,
          user: request.headers['x-api-key'] === ownerFixtureKey ? rawUser(ids.owner, 'Owner') : rawUser(ids.alice, 'Alice') };
        comments.get(value.albumId)?.push(activity);
        send(201, activity);
      });
      return;
    }
    if (request.method !== 'GET') return send(405, {});
    if (url.pathname === '/api/users/me') return send(200, request.headers['x-api-key'] === ownerFixtureKey ? rawUser(ids.owner, 'Owner') : rawUser(ids.alice, 'Alice'));
    if (url.pathname === '/api/albums') {
      const user = request.headers['x-api-key'] === ownerFixtureKey ? ids.owner : ids.alice;
      const visible = albums.map(withCurrentMembers).filter(album => album.albumUsers.some(entry => entry.user.id === user));
      if (url.searchParams.has('assetId')) return send(200, state.assetPresent ? visible.filter(album => [ids.album, ids.secondAlbum].includes(album.id)) : []);
      return send(200, url.searchParams.get('isShared') === 'true' ? visible.filter(album => album.shared) : visible);
    }
    const album = albums.find(album => `/api/albums/${album.id}` === url.pathname);
    if (album) return send(200, withCurrentMembers(album));
    if (url.pathname === '/api/activities' || url.pathname === '/api/activities/statistics') {
      const id = url.searchParams.get('albumId')!;
      if (id === state.failedAlbum) return send(503, {});
      if (!state.member) return send(403, {});
      const activities = comments.get(id) ?? [];
      return send(200, url.pathname.endsWith('statistics') ? { comments: activities.length, likes: 9 } : activities);
    }
    if (url.pathname === `/api/assets/${ids.asset}/thumbnail`) {
      response.writeHead(200, { 'Content-Type': 'image/jpeg' }); response.end(image); return;
    }
    send(404, {});
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  const address = server.address() as { port: number };
  return { state, url: `http://127.0.0.1:${address.port}/api/`, close: () => new Promise<void>((resolve, reject) => { server.close(error => error ? reject(error) : resolve()); server.closeAllConnections(); }) };
}
