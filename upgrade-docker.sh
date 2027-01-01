#!/bin/sh
# Pull the latest code, rebuild the images, and restart the containers.
set -eu
cd "$(dirname "$0")"

[ ! -e .git ] || git pull --ff-only
docker compose build
docker compose down
docker compose up -d
