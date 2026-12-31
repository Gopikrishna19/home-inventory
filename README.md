# Home Inventory

An online-only home inventory app. Browse cabinets as cards, manage items in door lists or the renameable default area, and search item names and placement notes across cabinets. Items with a quantity of zero are shown as out of stock.

Select items across a cabinet's lists and use Move to choose a destination cabinet and list. Notes and quantities are preserved. Cross-cabinet moves are recorded in the database; moves between lists in the same cabinet are not.

Select a list card to write its `hmi://<code>` link to an NFC tag, show it as a QR code and print a 2 × 1 in label, or copy it. Each code is 8 random characters, created the first time the list's link is opened and stored in the database with its cabinet and door. Labels stop working if the database is lost, so keep backups.

The scan buttons in the header open the scanned cabinet and highlight its list. The scan buttons in the move form move the selected items to the scanned list immediately. Only the app's own scanner understands these links. Camera and NFC access need HTTPS (or `localhost`), and NFC works only in Chrome on Android.

## Requirements

- Node.js 22.18+ (or 24.11+ / 26+) and npm

## Getting started

```sh
npm install
npm run db:migrate
npm run dev
```

Open the Vite URL printed in the terminal. The frontend proxies API requests to Fastify on port 3000. The default SQLite database is `server/prisma/inventory.db`; it persists across restarts. Set `DATABASE_URL` to a SQLite `file:` URL to choose another location, and run migrations with the same setting.

## Production

Run `./start.sh` to install dependencies, build, apply migrations, and start the server. To do those steps yourself, run `npm ci`, `npm run build`, `npm run db:migrate`, then `npm start`. Fastify serves the built frontend and API on `127.0.0.1:3000` by default; `HOST` and `PORT` can override those defaults. It uses the same default database as development.

## Docker Compose

```sh
git clone https://github.com/Gopikrishna19/home-inventory.git
cd home-inventory
docker compose up
```

No setup is needed beyond Docker. This serves the app on `127.0.0.1:3000`; add `-d` to run it in the background. Every `up` rebuilds from the current checkout (cached when nothing changed) and applies pending migrations, so run the same command after `git pull`. `PORT` changes the published port, and `BIND_ADDRESS` changes the published interface. The database lives in the `inventory-data` volume: `docker compose down` keeps it, while `docker compose down -v` deletes it. It starts empty, separate from the local development database.

To upgrade a running deployment, run `./upgrade-docker.sh`. It pulls the latest code, rebuilds the images, stops the containers with `docker compose down`, and starts them in the background.

### HTTPS with DuckDNS

Point your DuckDNS domain at the server's LAN IP, then run `cp .env.example .env`, set `DOMAIN` and `DUCKDNS_TOKEN`, and run `docker compose up -d`. This needs Docker Compose 2.24.4 or newer.

Caddy serves `https://<DOMAIN>` on ports 80 and 443 (HTTP redirects to HTTPS), and the app's own port is no longer published. The certificate comes from Let's Encrypt through a DNS challenge, so no port forwarding is needed. The first start can take a few minutes; check `docker compose logs caddy` if it fails.

**This milestone has no authentication.** Do not expose it to untrusted networks. Passkeys, backup sync, and PWA installation are not implemented yet.

## Checks

Run `npm run check`, `npm run build`, and `npm test`.
