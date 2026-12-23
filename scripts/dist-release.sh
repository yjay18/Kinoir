#!/bin/bash
# Build the Apple silicon and the Intel disk image from the last commit. Each gets a clean copy with its own ffmpeg,
# sharp and player module, because one shared node_modules would put Apple silicon parts into the Intel app.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$PWD"; COMMIT="$(git rev-parse HEAD)"; WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
mkdir -p dist
for ARCH in arm64 x64; do
  mkdir "$WORK/$ARCH"; git -C "$ROOT" archive "$COMMIT" | tar -x -C "$WORK/$ARCH"; cd "$WORK/$ARCH"
  ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm_config_arch=$ARCH npm ci --cpu=$ARCH --os=darwin
  ./scripts/bundle-model.sh
  ./scripts/build-mpv-embed.sh $ARCH
  "$ROOT/node_modules/.bin/electron-builder" --projectDir . --mac dmg --$ARCH --publish never
  mv dist/*.dmg "$ROOT/dist/"
done
