#!/usr/bin/env bash
set -euo pipefail
version=${1:-0.0.0}
target=build/custom_components/route_timeline
mkdir -p build
stage=$(mktemp -d build/route-timeline.XXXXXX)
trap 'rm -rf "$stage"' EXIT
git ls-files -z custom_components/route_timeline | tar --null -T - -cf - | tar -xf - --strip-components=2 -C "$stage"
mkdir "$stage/www"
cp -R frontend/dist/. "$stage/www/"
test -s "$stage/www/route-timeline-card.js"
jq --arg version "${version#v}" '.version = $version' "$stage/manifest.json" > "$stage/versioned.json"
mv "$stage/versioned.json" "$stage/manifest.json"
mkdir -p build/custom_components
rm -rf "$target"
mv "$stage" "$target"
rm -f build/route_timeline.zip
(cd "$target" && zip -qr ../../route_timeline.zip .)
unzip -tq build/route_timeline.zip
