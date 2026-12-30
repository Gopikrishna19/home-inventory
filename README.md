# Home Inventory

An online-only home inventory app. Browse cabinets as cards, manage items in door lists or the renameable default area, and search item names and placement notes across cabinets. Items with a quantity of zero are shown as out of stock.

Select items across a cabinet's lists and use Move to choose a destination cabinet and list. Notes and quantities are preserved. Cross-cabinet moves are recorded in the database; moves between lists in the same cabinet are not.

Select a list card to copy its `inventory://` location link. The default list uses a cabinet-only link; a door's link includes its door ID. Scanning and opening these links in the app are not implemented yet.

## Requirements

- Node.js 22.18+ (or 24.11+ / 26+) and npm

## Getting started

```sh
npm install
npm run db:migrate
npm run dev
```

Open the Vite URL printed in the terminal. The frontend proxies API requests to Fastify on port 3000. The default SQLite database is `server/prisma/inventory.db`; it persists across restarts. Set `DATABASE_URL` to a SQLite `file:` URL to choose another location, and run migrations with the same setting.

For a production build, run `npm run build`, then from `server/` run `NODE_ENV=production node dist/src/index.js`. Run database migrations first. Fastify serves the built frontend and API on `127.0.0.1:3000` by default; `HOST` and `PORT` can override those defaults.

**This milestone has no authentication or HTTPS.** Do not expose it to untrusted networks. Passkeys, scanning, backup sync, PWA installation, and container deployment are not implemented yet.

## Checks

Run `npm run check`, `npm run build`, and `npm test`.
