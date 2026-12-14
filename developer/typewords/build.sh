#!/usr/bin/env bash
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
runtime="$here/../../TypeWords"
revision=1bcc2a2c0a169b37bea26b73f5a46a91d803558f
checkout=$(mktemp -d "${TMPDIR:-/tmp}/ielts-typewords.XXXXXX")
trap 'rm -rf "$checkout"' EXIT

git -C "$checkout" init -q
git -C "$checkout" fetch --depth 1 https://github.com/zyronon/TypeWords.git "$revision"
git -C "$checkout" checkout -q --detach FETCH_HEAD
git -C "$checkout" apply "$here/upstream.patch"
cp -R "$here/ielts" "$checkout/ielts"
cp "$here/ielts.vite.config.ts" "$checkout/ielts.vite.config.ts"

cd "$checkout"
pnpm install --frozen-lockfile --ignore-scripts
pnpm exec nuxt prepare
pnpm exec vite build --config ielts.vite.config.ts

mkdir -p "$runtime/sound" "$runtime/imgs"
cp .ielts-dist/typewords.js .ielts-dist/typewords.css LICENSE "$runtime/"
cp public/imgs/empty.svg "$runtime/imgs/"
cp public/sound/beep.wav public/sound/correct.wav "$runtime/sound/"
cp -R public/sound/key-sounds "$runtime/sound/"
