# <img src="static/icon.svg" alt="" width="40" height="40"> Immich Notify

Get browser push notifications when someone mentions you in an Immich shared album, even with the tab closed. Open the mention to see the comment and photo, reply, or continue in Immich. Each user connects their own Immich account, and the app checks their current access before showing comments or photos.

## Run with Docker

You need Docker Compose, a reachable Immich v3 server, and an HTTPS hostname for Immich Notify protected by Cloudflare Access. Use a browser that supports Web Push.

### Build or pull the image

On an x86-64 Docker host, pull the image from the [GitHub release](https://github.com/ghan1t/immich-notify/releases) and tag it with the image name in [compose.yaml](compose.yaml).

```sh
docker pull ghcr.io/ghan1t/immich-notify:0.1.0
docker tag ghcr.io/ghan1t/immich-notify:0.1.0 immich-notify:0.1.0
```

If the GitHub Container Registry package is private, sign in with `docker login ghcr.io` using a token with `read:packages` access. To build from source, see [Build a local Docker image](#build-a-local-docker-image).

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

For a GitHub release, pull the new image, give it a local tag for that version, and update the `image` in `compose.yaml` to match. Recreate the container using the same data directory and `APP_ORIGIN` to preserve inbox history and enrolled devices.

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

### Build a local Docker image

Plain Docker builds and automatic smoke tests on feature branches use the development version `0.0.0-dev`. Build and test the image locally with these commands.

```sh
docker build -t immich-notify:0.0.0-dev .
npm run test:container
```

To calculate a version from local Git history, use a full checkout with up-to-date tags. Extract the standalone GitVersion 7.0.1 archive for your platform and make the `gitversion` executable available on your `PATH`. The archive bundles the runtime. [GitVersion 7.0.1 downloads](https://github.com/GitTools/GitVersion/releases/tag/7.0.1)

```sh
version=$(gitversion --show-variable SemVer) &&
  docker build --build-arg "APP_VERSION=$version" \
    --label "org.opencontainers.image.version=$version" \
    -t "immich-notify:$version" .
```

Set `CONTAINER_IMAGE="immich-notify:$version"` for `npm run test:container` or `LOCAL_IMAGE="immich-notify:$version"` for `docker compose -f compose.local.yaml up`.

### Run a compiled build

Enable local sign-in both at build time and at runtime.

```sh
LOCAL_PUSH_TEST=true npm run build
HOST=localhost PORT=3000 APP_ORIGIN=http://localhost:3000 AUTH_MODE=local LOCAL_PUSH_TEST=true npm start
```

Open <http://localhost:3000> and allow notifications for this origin. Browser subscriptions are specific to the hostname and port. Rebuild and restart after source changes.

## Releases

The [CI and release workflow](.github/workflows/ci.yml) runs type checks, unit tests, production HTTP smoke tests, and container smoke tests without a live Immich server. It starts on pushes to `main`, `feat/*`, or `feature/*` in this repository and on manual dispatches.

- A push to a `feat/*` or `feature/*` branch runs the tests with the development image version.
- A push to `main`, including a merged pull request, automatically builds and publishes a stable version such as `0.1.0`. Stable builds also update the `latest` image tag.
- Once the workflow is on `main`, publish a beta from **Actions → CI and release → Run workflow** by selecting a `feat/*` or `feature/*` branch. A branch such as `feat/album-filters` produces a version such as `0.1.0-beta-album-filters.3`.

Open the run’s **Summary** page to see the calculated Git tag. A feature-branch push shows a beta preview, and a release run shows the tag it will publish after the tests pass.

Before the first release, tag a commit on `main` with `0.0.0` and push that tag. GitVersion uses it as the baseline for `0.1.0` on a subsequent commit. It defaults to a minor bump. For a major bump, put `GitVersion: breaking` on its own line in the merge commit message.

The workflow publishes the tested image to GHCR and creates a GitHub release with the same version as its Git and image tags. The release includes the image reference and a commit changelog.
