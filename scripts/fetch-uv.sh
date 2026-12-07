#!/usr/bin/env bash
# Fetches the uv binary for the host target triple into src-tauri/binaries so
# that Tauri can bundle it as an external binary (externalBin "binaries/uv").
set -euo pipefail
VERSION="${UV_VERSION:-0.13.13}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
mkdir -p "$ROOT/src-tauri/binaries"

case "$(uname -s)-$(uname -m)" in
  Darwin-arm64) TRIPLE="aarch64-apple-darwin"; EXT="tar.gz" ;;
  Darwin-x86_64) TRIPLE="x86_64-apple-darwin"; EXT="tar.gz" ;;
  Linux-x86_64) TRIPLE="x86_64-unknown-linux-gnu"; EXT="tar.gz" ;;
  MINGW64_NT-*-x86_64|MSYS_NT-*-x86_64) TRIPLE="x86_64-pc-windows-msvc"; EXT="zip" ;;
  *) echo "unsupported host: $(uname -s)-$(uname -m)"; exit 1 ;;
esac

if [ "${EXT}" = "zip" ]; then
  OUT="$ROOT/src-tauri/binaries/uv-$TRIPLE.exe"
else
  OUT="$ROOT/src-tauri/binaries/uv-$TRIPLE"
fi
if [ -f "$OUT" ] || [ -f "$OUT.exe" ]; then
  echo "uv already present for $TRIPLE"
  exit 0
fi

URL="https://github.com/astral-sh/uv/releases/download/$VERSION/uv-$TRIPLE.$EXT"
TMP="$(mktemp -d)"
echo "downloading $URL"
curl -fsSL "$URL" -o "$TMP/uv.$EXT"
if [ "$EXT" = "zip" ]; then
  unzip -q "$TMP/uv.$EXT" -d "$TMP"
else
  tar -xzf "$TMP/uv.$EXT" -C "$TMP"
fi
BIN="$(find "$TMP" -type f -name uv -o -type f -name uv.exe | head -1)"
cp "$BIN" "$OUT"
chmod +x "$OUT"
echo "uv -> $OUT"
