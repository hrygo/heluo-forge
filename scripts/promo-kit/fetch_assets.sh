#!/usr/bin/env bash
# Fetch repo-external promo assets (series BGM) into scripts/promo-kit/assets/.
set -euo pipefail

KIT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ASSET_DIR="$KIT_DIR/assets"
BGM="$ASSET_DIR/blueprints-of-ambition.m4a"
BGM_ID="1oa2EBhzeXSnblurbdLYNRbhSyQ77K74-"
BGM_SHA="61dbfe0200c649cdebdec36d571b237b7b0ea9bb8dc85fb407ecd3716699b04b"

sha256() {
  python3 -c 'import hashlib,sys; print(hashlib.sha256(open(sys.argv[1], "rb").read()).hexdigest())' "$1"
}

if [[ -f "$BGM" && "$(sha256 "$BGM")" == "$BGM_SHA" ]]; then
  echo "Shared BGM already present: $BGM"
  exit 0
fi

mkdir -p "$ASSET_DIR"
tmp="$(mktemp "${TMPDIR:-/tmp}/promo-bgm.XXXXXX")"
trap 'rm -f "$tmp"' EXIT

echo "Downloading shared BGM from Google Drive..."
curl -fLsS --retry 3 --connect-timeout 20 -o "$tmp" "https://drive.google.com/uc?export=download&id=$BGM_ID"
actual="$(sha256 "$tmp")"
if [[ "$actual" != "$BGM_SHA" ]]; then
  echo "Checksum mismatch for downloaded BGM: expected $BGM_SHA, got $actual" >&2
  exit 1
fi
mv "$tmp" "$BGM"
echo "Fetched shared BGM: $BGM"
