#!/bin/bash
# build-mpv-embed.sh [arm64|x64]: build the embedded-mpv native module (macOS). Needs Xcode command line tools and
# mpv's headers (brew install mpv). Without the module Kinoir falls back to IINA.
set -e
cd "$(dirname "$0")/.."
NODE_INC="$(dirname "$(node -p process.execPath)")/../include/node"
MPV_INC="${MPV_INCLUDE:-$(brew --prefix 2>/dev/null)/include}"
[ -f "$NODE_INC/node_api.h" ] || { echo "Node headers not found at $NODE_INC"; exit 1; }
[ -f "$MPV_INC/mpv/client.h" ] || { echo "mpv headers not found (brew install mpv)"; exit 1; }
ARCH="${1:-$(uname -m)}"; ARCH="${ARCH/#x64/x86_64}"
mkdir -p electron/native
clang++ -arch "$ARCH" -mmacosx-version-min=12.0 -std=c++17 -O2 -fobjc-arc -bundle -undefined dynamic_lookup \
  -I"$NODE_INC" -I"$MPV_INC" -framework Cocoa -framework QuartzCore -framework CoreGraphics -framework MediaPlayer \
  native/mpv-embed.mm native/PlayerSettings.mm native/PlayerNavigation.mm native/DisplayProfile.mm -o electron/native/kinoir_mpv.node
echo "Built electron/native/kinoir_mpv.node for $ARCH"
