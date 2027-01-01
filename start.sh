#!/bin/sh
# Install, build, and serve the app in production mode.
set -eu
cd "$(dirname "$0")"

npm ci --include=dev
npm run build
exec npm start
