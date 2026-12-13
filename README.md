# <img src="static/icon.svg" alt="" width="40" height="40"> Immich Notify

Get browser push notifications when someone mentions you in an Immich shared album, even with the tab closed. Open the mention to see the comment and photo, reply, or continue in Immich. Each user connects their own Immich account, and the app checks their current access before showing comments or photos.

## Run with Docker

You need Docker Compose, a reachable Immich v3 server, and an HTTPS hostname for Immich Notify protected by Cloudflare Access. Use a browser that supports Web Push.

### Build or pull the image

Build on the Docker host with the tag used by [compose.yaml](compose.yaml).

```sh
docker build -t immich-notify:0.7.0 .
```

To build on a different machine, publish to your registry. This example targets an x86-64 Docker host.

```sh
docker buildx build --platform linux/amd64 --push \
  -t registry.example.com/immich-notify:0.7.0 \
  -t registry.example.com/immich-notify:latest .
```

On the Docker host, pull and tag the image for the supplied Compose file.

```sh
docker pull registry.example.com/immich-notify:0.7.0
docker tag registry.example.com/immich-notify:0.7.0 immich-notify:0.7.0
```

### Configure and start

Create `.env` beside `compose.yaml` with your own values.

```dotenv
APP_ORIGIN=https://immich-notify.example.com
CF_ACCESS_TEAM_DOMAIN=https://your-team.cloudflareaccess.com
CF_ACCESS_AUD=your-access-application-audience
APP_ADMIN_EMAILS=you@example.com
VAPID_SUBJECT=mailto:you@example.com
IMMICH_URL=http://192.168.1.20:2283
PUSH_DATA_PATH=/srv/immich-notify/data
```

Set `APP_ORIGIN` to the public HTTPS origin of Immich Notify. Use your Cloudflare Access team's domain and the application's audience tag for the `CF_ACCESS` settings. List administrator login emails in `APP_ADMIN_EMAILS`, separated by commas. `VAPID_SUBJECT` supplies the Web Push contact address. Set `IMMICH_URL` to a private Immich address reachable from the container.

Create the data directory for a fresh installation. The Compose service runs as UID and GID `568`.

```sh
chmod 600 .env
sudo install -d -m 700 -o 568 -g 568 /srv/immich-notify/data
docker compose up -d
docker compose logs -f immich-notify
```

Route the public hostname through Cloudflare Access to `http://127.0.0.1:3080` on the Docker host. For a containerized tunnel or proxy, join the app to a shared Docker network and use `http://immich-notify:3000` as the upstream. Preserve the public `Host` header through the tunnel and reverse proxy, and apply Cloudflare Access to every path, including API requests and images.

### Connect your Immich account

Sign in and open **Config**. Add an API key from your Immich account with the following permissions.

- `user.read`
- `album.read`
- `activity.read`
- `activity.statistics`
- `asset.view`
- `activity.create` if you want to reply through the app

Your Immich email must match your sign-in email unless an administrator approves the mapping. Choose your mention names without the `@`, allow the browser's notification prompt, and check enrollment under **Devices**.

The first successful scan records existing comments for each album. Add a new mention after that scan to test delivery. The app checks for comments every five minutes by default (`IMMICH_POLL_INTERVAL_SECONDS`). The push service can retain an undelivered notification for up to 24 hours by default (`PUSH_TTL_SECONDS`).

### Backups and updates

Back up the whole data directory with the container stopped. It contains the inbox, subscriptions, VAPID keys, account mappings, and Immich API keys. The API keys are stored in plaintext, so restrict access to the backups.

After building or pulling and tagging a replacement image, recreate the container using the same data directory and `APP_ORIGIN` to preserve inbox history and enrolled devices.

```sh
docker compose up -d --force-recreate immich-notify
```

The app fetches photos from Immich on demand and retains inbox text and history. A displayed notification may still show content after Immich access is revoked. Loading a notification image requires a valid Cloudflare Access session.

## Local development

Install Node.js 24 or newer and npm. The SvelteKit server runs both the website and the comment checks. Local sign-in works through a loopback address. Docker builds require Cloudflare Access.

```sh
npm ci
cp .env.example .env
mkdir -p .data
```

Set `IMMICH_URL` and `VAPID_SUBJECT=mailto:you@example.com` in `.env`. Set `APP_ADMIN_EMAILS` if you need administrator access. Save your local test accounts in `.data/immich-config.json`.

```json
{
  "users": [
    { "email": "you@example.com", "immichUserId": null, "aliases": ["your-handle"] }
  ]
}
```

Generate the local notification keys and start the development server.

```sh
npm run push:setup
npm run dev
```

Open <http://localhost:5173>, choose an account in **Local test user**, and add its Immich API key under **Config**. Use separate browser profiles to test several users at once. For a local Immich fixture, run `npm run immich:fixture` and follow the printed instructions.

### Run checks

```sh
npm run check
npm test
npm run test:smoke
```

To test the production Docker image after building it, run `npm run test:container`. Set `CONTAINER_IMAGE` if you built with a different tag.

### Run a compiled build

Enable local sign-in both at build time and at runtime.

```sh
LOCAL_PUSH_TEST=true npm run build
HOST=localhost PORT=3000 APP_ORIGIN=http://localhost:3000 AUTH_MODE=local LOCAL_PUSH_TEST=true npm start
```

Open <http://localhost:3000> and allow notifications for this origin. Browser subscriptions are specific to the hostname and port. Rebuild and restart after source changes.

## Release versioning

The app version comes from `package.json` and is copied into the container. While the project is pre-1.0, use a minor bump for compatibility changes and a patch bump for fixes.

1. Run `npm version <version> --no-git-tag-version` to update the manifest and lockfile.
2. Update the image tags in `compose.yaml`, `compose.local.yaml`, `tests/container.smoke.ts`, and the examples above.
3. Build and smoke-test the image. Publish it under both the version number and `latest`. Deploy with the version tag to choose a specific release.
