#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
EXT_DIR="$ROOT_DIR/extension"
DIST_DIR="$ROOT_DIR/dist"

VERSION="$(node -e "const m = require('$EXT_DIR/manifest.json'); console.log(m.version);")"
ARCHIVE_NAME="gmail-voice-reply-v${VERSION}.zip"
STAGE_DIR="$(mktemp -d)"
trap 'rm -rf "$STAGE_DIR"' EXIT

# Validate manifest and JS syntax before packaging
node -e "JSON.parse(require('fs').readFileSync('$EXT_DIR/manifest.json', 'utf8'));"
for f in "$EXT_DIR"/src/*.js; do
  node --check "$f"
done

mkdir -p "$DIST_DIR" "$STAGE_DIR/gmail-voice-reply"
cp -R "$EXT_DIR/manifest.json" "$EXT_DIR/icons" "$EXT_DIR/src" "$STAGE_DIR/gmail-voice-reply/"
find "$STAGE_DIR" -name '.DS_Store' -delete

rm -f "$DIST_DIR/$ARCHIVE_NAME" "$DIST_DIR/$ARCHIVE_NAME.sha256"
(cd "$STAGE_DIR" && zip -qr "$DIST_DIR/$ARCHIVE_NAME" "gmail-voice-reply")

node -e "
const fs = require('fs');
const crypto = require('crypto');
const hash = crypto.createHash('sha256').update(fs.readFileSync('$DIST_DIR/$ARCHIVE_NAME')).digest('hex');
fs.writeFileSync('$DIST_DIR/$ARCHIVE_NAME.sha256', hash + '  $ARCHIVE_NAME\n');
"

echo "Built $DIST_DIR/$ARCHIVE_NAME"
cat "$DIST_DIR/$ARCHIVE_NAME.sha256"
