#!/bin/sh
# Pull the latest code, then install, build, and start the app. Stop the running app first.
set -eu
cd "$(dirname "$0")"

[ ! -e .git ] || git pull --ff-only
npm ci --include=dev
npm run build
exec npm start
