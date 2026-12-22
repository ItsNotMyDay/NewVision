#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
SIDECAR_DIR="$ROOT_DIR/src-tauri/binaries"
SIDECAR_PATH="$SIDECAR_DIR/go2rtc-x86_64-unknown-linux-gnu"
RELEASE_JSON="$(mktemp)"
trap 'rm -f "$RELEASE_JSON"' EXIT

if [[ "$(uname -m)" != "x86_64" ]]; then
  echo "NewVision Linux AppImage currently supports x86_64 only (detected: $(uname -m))." >&2
  exit 1
fi

for command_name in curl jq sha256sum file; do
  if ! command -v "$command_name" >/dev/null 2>&1; then
    echo "Required command is missing: $command_name" >&2
    exit 1
  fi
done

curl --fail --silent --show-error --location \
  -H "Accept: application/vnd.github+json" \
  -H "X-GitHub-Api-Version: 2022-11-28" \
  -H "User-Agent: NewVision-GitHub-Actions" \
  "https://api.github.com/repos/AlexxIT/go2rtc/releases/latest" \
  -o "$RELEASE_JSON"

ASSET_URL="$(jq -er '.assets[] | select(.name == "go2rtc_linux_amd64") | .browser_download_url' "$RELEASE_JSON")"
EXPECTED_DIGEST="$(jq -er '.assets[] | select(.name == "go2rtc_linux_amd64") | .digest // empty' "$RELEASE_JSON" || true)"

mkdir -p "$SIDECAR_DIR"
echo "Downloading official go2rtc Linux x64 sidecar..."
curl --fail --silent --show-error --location "$ASSET_URL" -o "$SIDECAR_PATH"

if [[ "$EXPECTED_DIGEST" == sha256:* ]]; then
  printf '%s  %s\n' "${EXPECTED_DIGEST#sha256:}" "$SIDECAR_PATH" | sha256sum --check -
else
  echo "Warning: GitHub Release does not publish a SHA-256 digest for this asset." >&2
fi

chmod 755 "$SIDECAR_PATH"
if ! file --brief "$SIDECAR_PATH" | grep -qE 'ELF 64-bit.*x86-64'; then
  echo "Downloaded go2rtc file is not a Linux x86_64 ELF executable." >&2
  exit 1
fi

echo "Prepared Linux sidecar:"
file "$SIDECAR_PATH"
