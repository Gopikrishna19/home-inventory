#!/bin/sh
# Install, build, migrate, and serve the app in production mode.
set -eu
cd "$(dirname "$0")"

npm ci --include=dev
npm run build
npm run db:migrate
exec npm start
