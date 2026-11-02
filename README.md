# <img src="static/icon.svg" alt="" width="40" height="40"> Immich Notify

Get a notification when someone mentions you in an Immich shared album. Read the comment, see the photo, and reply from your browser.

- Choose the names people can use to mention you, such as `@bob`.
- Receive notifications on your phone or computer, even when the page is closed.
- Find your mentions in a private inbox and open the original photo or album in Immich.
- Connect several devices and remove any you no longer use.

Each person connects their own Immich account. The app checks their access before showing a comment or photo.

Immich Notify is an independent project and is not affiliated with or endorsed by Immich.

## Run with Docker

You need Docker Compose, an Immich server, and an HTTPS address for this app protected by Cloudflare Access. Your browser must support push notifications.

### Build and configure

Build the image from this repository on your Docker host:

```sh
docker build -t immich-notify:0.6.0 .
```

Create `.env` beside [compose.yaml](compose.yaml) with your settings:

```dotenv
APP_ORIGIN=https://immich-notify.example.com
CF_ACCESS_TEAM_DOMAIN=https://your-team.cloudflareaccess.com
CF_ACCESS_AUD=your-access-application-audience
APP_ADMIN_EMAILS=you@example.com
VAPID_SUBJECT=mailto:you@example.com
IMMICH_URL=http://immich-server:2283
PUSH_DATA_PATH=/srv/immich-notify/data
```

Use your app's HTTPS address for `APP_ORIGIN` and your Cloudflare Access team domain and application audience for the two `CF_ACCESS` values. Set `APP_ADMIN_EMAILS` to the login emails of your administrators, separated by commas. `VAPID_SUBJECT` is a contact address for the browser push service.

`IMMICH_URL` must be reachable from inside the container. `PUSH_DATA_PATH` is the directory where the app keeps its data.

### Start the app

Create that directory with the ownership required by the Compose service, then start it:

```sh
chmod 600 .env
sudo install -d -m 700 -o 568 -g 568 /srv/immich-notify/data
docker compose up -d
docker compose logs -f immich-notify
```

Route your HTTPS address through Cloudflare Access to `http://127.0.0.1:3080` on the Docker host. Preserve the public Host header and protect every path, including images and API requests. If your tunnel or proxy runs in Docker, connect it to the app through a shared Docker network at `http://immich-notify:3000`.

The Docker image requires Cloudflare Access. For local development without it, use the Node setup below. See [deployment details](docs/deployment.md) if you build the image on a different machine.

### Connect your Immich account

Sign in and open Config. Add an API key from your own Immich account and choose your mention names without the `@`.

The key needs these permissions:

- `user.read`
- `album.read`
- `activity.read`
- `activity.statistics`
- `asset.view`
- `activity.create` if you want to reply through the app

Your Immich email must match your login email unless an administrator approves the account mapping. Open Devices to enable notifications for your browser.

The app checks for comments every five minutes by default. Its first scan records existing comments without sending notifications. New comments can then trigger notifications. Adding a mention name does not send alerts for older comments.

### Backups and updates

Back up the whole data directory with the container stopped. It holds the inbox, device subscriptions, notification keys, account settings, and Immich API keys. Keep backups private because the API keys are stored in plaintext.

After building or loading a replacement image, restart with:

```sh
docker compose up -d --force-recreate immich-notify
```

Keep the same data directory, notification keys, and HTTPS address so devices stay connected and inbox history remains available. The app can reopen its current database format. It does not import data from older prototypes.

The app fetches photos from Immich when needed and keeps no image files. It keeps inbox text and history until you remove the data. A notification already on a device may still show content after someone loses access in Immich. An expired Cloudflare Access session can also prevent a notification image from loading. See [account and key details](docs/per-user-keys.md) and [photo privacy](docs/media-privacy.md).

## Local development

Install Node.js 24 or newer and npm. The app uses SvelteKit, TypeScript, and SQLite. One server runs both the website and the background comment checks.

```sh
npm ci
cp .env.example .env
```

Set `IMMICH_URL` and `VAPID_SUBJECT=mailto:you@example.com` in `.env`. Add your email to `APP_ADMIN_EMAILS` if you need administrator access.

Create the local data directory:

```sh
mkdir -p .data
```

Save your test accounts in `.data/immich-config.json`:

```json
{
  "users": [
    { "email": "you@example.com", "immichUserId": null, "aliases": ["your-handle"] }
  ]
}
```

Generate the local notification keys and start the development server:

```sh
npm run push:setup
npm run dev
```

Open http://localhost:5173. Choose an account in the Local test user dropdown, then add its Immich API key under Config. The dropdown uses the accounts in your JSON file. Use separate browser profiles to test several users at once.

Local sign-in works only through a loopback address such as localhost. The app still checks API key ownership and Immich permissions. To test notifications, add a new comment mentioning your chosen name after the first scan. For a fake Immich server, run `npm run immich:fixture` and follow the instructions it prints.

### Run checks

```sh
npm run check
npm test
npm run test:smoke
```

To check the Docker image after building it:

```sh
npm run test:container
```

### Run a compiled build

Enable local sign-in when you build and when you start the server:

```sh
LOCAL_PUSH_TEST=true npm run build
HOST=localhost PORT=3000 AUTH_MODE=local LOCAL_PUSH_TEST=true npm start
```

Open http://localhost:3000. Enable notifications again for this address. Different ports, or switching between localhost and 127.0.0.1, create separate browser subscriptions.

Rebuild and restart this server after source changes. The development server reloads changes automatically. Docker always uses Cloudflare Access, including when it runs locally. See [local Docker details](docs/local-docker-stage6.md).
