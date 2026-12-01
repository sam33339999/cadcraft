#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# package-webos.sh — the browser edition for a Web OS window (WEBOS.md): cadcraft-web-<version>.zip, one top folder
# cadcraft-web-<version>/ holding the browser edition as devshell/edition.mjs builds it, with cc-bridge-webos.js beside
# index.html and loaded first in its <head>. Every path in it is relative, so the folder's contents work from /cadcraft/.
#
#   VERSION=0.12.1-webos.1 DIST=/tmp/out bash integrations/file-manager-bridge/package-webos.sh
#
# VERSION is the release's: CadCraft's own version (Makefile VERSION), optionally followed by a suffix for this fork's
# packaging (-webos.1, -webos.2 …). The edition is built as that CadCraft version, rendered without PHP (CC_RENDER=node).
# The zip lists files in sorted order with every date set to SOURCE_DATE_EPOCH (default: the last commit's), so the same
# commit gives the same bytes.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
: "${VERSION:?VERSION=<cadcraft version>[-suffix] is needed}"
: "${DIST:?DIST=<output folder> is needed}"

if ! [[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+([.+-][0-9A-Za-z.+-]+)?$ ]]; then
  echo "package-webos: VERSION '$VERSION' is not <major>.<minor>.<patch>[-suffix]" >&2; exit 1
fi
cc_version="$(sed -n 's/^VERSION *?= *//p' "$repo/Makefile" | head -n1)"
base="${VERSION%%[-+]*}"
if [[ "$base" != "$cc_version" ]]; then
  echo "package-webos: VERSION $VERSION does not start with CadCraft's version $cc_version (Makefile VERSION)" >&2; exit 1
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
export SOURCE_DATE_EPOCH="${SOURCE_DATE_EPOCH:-$(git -C "$repo" log -1 --format=%ct)}"   # release.json's packed_at, and every date in the zip
CC_RENDER=node node "$repo/devshell/edition.mjs" --version "$cc_version" --out "$work"
edition="$work/cadcraft-browser-edition-v$cc_version"
[[ -f "$edition/index.html" ]] || { echo "package-webos: the edition build made no $edition/index.html" >&2; exit 1; }

name="cadcraft-web-$VERSION"
mkdir -p "$DIST"
rm -rf "${DIST:?}/$name" "$DIST/$name.zip" "$DIST/$name.zip.sha256"
mv "$edition" "$DIST/$name"
cp "$here/cc-bridge-webos.js" "$DIST/$name/cc-bridge-webos.js"

# the bridge must run before the app's modules: first thing in <head>, by a relative path
heads="$(grep -c '<head>' "$DIST/$name/index.html" || true)"
[[ "$heads" == 1 ]] || { echo "package-webos: index.html has $heads '<head>' tags, expected 1" >&2; exit 1; }
sed -i 's|<head>|<head>\n<script src="cc-bridge-webos.js"></script>|' "$DIST/$name/index.html"

find "$DIST/$name" -exec touch -h -d "@$SOURCE_DATE_EPOCH" {} +
(cd "$DIST" && find "$name" -print | LC_ALL=C sort | TZ=UTC zip -q -X -@ "$name.zip")
(cd "$DIST" && sha256sum "$name.zip" >"$name.zip.sha256")
echo "package-webos: $DIST/$name.zip"
cat "$DIST/$name.zip.sha256"
