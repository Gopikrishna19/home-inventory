# Home Inventory

An online-only home inventory app. Browse cabinets as cards, manage items in door lists or the renameable default area, and search item names and placement notes across cabinets. Items with a quantity of zero are shown as out of stock.

Select items across a cabinet's lists and use Move to choose a destination cabinet and list. Notes and quantities are preserved. Cross-cabinet moves are recorded in the database; moves between lists in the same cabinet are not.

Select a list card to write its `hmi://<code>` link to an NFC tag, show it as a QR code and print a 2 × 1 in label, or copy it. Each code is 8 random characters, created the first time the list's link is opened and stored in the database with its cabinet and door. Labels stop working if the database is lost, so keep backups.

The scan buttons in the header open the scanned cabinet and highlight its list. The scan buttons in the move form move the selected items to the scanned list immediately. Only the app's own scanner understands these links. Camera and NFC access need HTTPS (or `localhost`), and NFC works only in Chrome on Android.

## Sign-in and admin

People sign in with a passkey, which their device unlocks with a fingerprint, face, or screen lock. The first time, they choose **Request access** and enter their name. They see nothing until the admin approves them, and can then sign in and edit the inventory. A declined or revoked person who signs in again goes back to waiting for approval. A device without the person's passkey needs its own request. Cross-cabinet moves record who made them.

The admin page (`#/admin`) uses only the master password from `ADMIN_PASSWORD`. It approves people and sets the home name. It does not give access to the inventory. User sessions end when the browser closes, after 12 hours, or when the server restarts; admin sessions last an hour. Five wrong passwords in a row lock admin sign-in for a minute.

Passkeys need HTTPS or `localhost` (not `127.0.0.1`) and belong to the exact hostname. If the hostname changes, everyone must request access again.

### Google Drive connection

The admin can optionally save a Google OAuth web application's client ID and secret, then connect a Google account. Enable the Google Drive API and configure the redirect URI as `https://<your-host>/api/google/callback` (or `http://localhost:5173/api/google/callback` for development). The app requests only the `drive.file` scope.

The credentials and refresh token live in `google-credentials.json` beside the database, not in the database itself. Protect that file: it grants access to the app's Drive files. In Docker it is stored in the `inventory-data` volume. Removing credentials in Admin deletes the local file but does not revoke access in your Google account or delete Drive files. Keep the same OAuth client ID to access files created by this app after a server restore.

Automatic backups are enabled by default and group changes for up to five minutes before uploading when Drive is connected. Uploads run in the background, retry after failures, and use a consistent SQLite snapshot. Admin can pause automatic backups, run one immediately, and see the last success or an error. The app creates one `home-inventory.db` file in My Drive and updates that same file; it can be moved to another folder within the same My Drive. An existing backup keeps its original name. Google may remove older versions after 30 days or 100 newer revisions. Changes are not protected in Drive until an upload succeeds.

On startup and before uploading, the app checks whether the Drive file changed since this database last synced. If it changed, the sync history is unknown, or Drive cannot be checked, automatic uploads are paused. Admin can choose **Back up now** to replace the Drive backup or **Restore from Drive** to replace the local inventory, with confirmation. Existing installations have no recorded Drive timestamp until the first backup or restore after upgrading, so they require an explicit choice.

Use only **one inventory per Google account and OAuth client**. The check is not an atomic lock on Drive: simultaneous uploads from two installations can still overwrite each other, even if the backup file is moved to another folder.

### Recovery

If the database is missing but the Google connection remains, the app attempts to restore its Drive backup before applying migrations. If it cannot restore, it opens a recovery screen instead of creating an empty database. Sign in with the master password, resolve the error, and retry. The app refuses to overwrite a database or proceed when SQLite sidecar files are present without it.

If the entire volume was lost, sign in on the recovery screen, enter the same Google OAuth client ID and secret, and connect the same Google account. Select **Restore backup**, then restart the app (for Docker, run `docker compose restart inventory`). Recovery validates and migrates a temporary copy before installing it; it does not upload a backup.

When restoring over an existing inventory from Admin, the app temporarily blocks requests while it validates the backup and swaps the database. It keeps a private `.home-inventory.db-before-restore-*.db` copy beside the database for rollback. Protect that copy and remove it manually when it is no longer needed.

For a genuinely new installation, select **Start a new inventory** on the recovery screen and confirm, then restart. If a previously unassociated Drive backup is later found, backups fail rather than overwrite it. A failed initial upload may also require recovery if Drive received the file but the app could not record the successful upload.

## Requirements

- Node.js 22.18+ (or 24.11+ / 26+) and npm

## Getting started

```sh
npm install
cp server/.env.example server/.env # then set ADMIN_PASSWORD in server/.env
chmod 600 server/.env
npm run dev
```

Open the Vite URL printed in the terminal. On first startup, sign in on the recovery screen and choose **Start a new inventory**, then restart the server. Local development reads `server/.env`, which is ignored by Git; there is no default master password. Restart the server after changing the file. Environment variables already set in the shell take precedence. The frontend proxies API requests to Fastify on port 3000. The default SQLite database is `server/prisma/home-inventory.db`; it persists across restarts. Set `DATABASE_URL` in `server/.env` or the shell to choose another SQLite `file:` path; migrations use the same setting. Paths are literal and do not support query parameters.

If upgrading an existing installation, stop every process using the database before renaming `inventory.db` to `home-inventory.db` in the same directory. Preserve and rename any SQLite sidecar files (`-wal`, `-shm`, or `-journal`) to match. The app refuses to create the new default database while only the old database remains, preventing an accidental empty inventory.

## Production

Set `ADMIN_PASSWORD`, then run `./start.sh` to install dependencies, build, and start the server. To do those steps yourself, run `npm ci`, `npm run build`, then `npm start`. Startup applies migrations to an existing database; `npm run db:migrate` refuses to create a missing database. Fastify serves the built frontend and API on `127.0.0.1:3000` by default; `HOST` and `PORT` can override those defaults. It uses the same default database as development.

## Docker Compose

```sh
git clone https://github.com/Gopikrishna19/home-inventory.git
cd home-inventory
cp .env.example .env # then set ADMIN_PASSWORD in .env
docker compose up
```

This serves the app on `http://localhost:3000`, reachable only from the same machine; add `-d` to run it in the background. Every `up` rebuilds from the current checkout (cached when nothing changed) and applies pending migrations to an existing database, so run the same command after `git pull`. `PORT` changes the published port, and `BIND_ADDRESS` changes the published interface. The database lives in the `inventory-data` volume: `docker compose down` keeps it, while `docker compose down -v` deletes it. A new volume needs the explicit setup choice above and is separate from the local development database.

To upgrade a running deployment, run `./upgrade-docker.sh`. It pulls the latest code, rebuilds the images, stops the containers with `docker compose down`, and starts them in the background.

### HTTPS with DuckDNS

Point your DuckDNS domain at the server's LAN IP, uncomment the HTTPS lines in `.env`, set `DOMAIN` and `DUCKDNS_TOKEN`, and run `docker compose up -d`. This needs Docker Compose 2.24.4 or newer.

Caddy serves `https://<DOMAIN>` on ports 80 and 443 (HTTP redirects to HTTPS), and the app's own port is no longer published. The certificate comes from Let's Encrypt through a DNS challenge, so no port forwarding is needed. The first start can take a few minutes; check `docker compose logs caddy` if it fails.

Keep the server on your own network.

### Install the app

On Android, open the app over HTTPS in Chrome. Open the browser menu and choose **Install app**, or **Add to Home screen** followed by **Install**. The installed app still needs a connection to your server.

## Checks

Run `npm run check`, `npm run build`, and `npm test`.
