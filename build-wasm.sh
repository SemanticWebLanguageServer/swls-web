#!/usr/bin/env sh
# Builds the swls-wasm npm package: compiles the crate to wasm with the `web`
# target, then injects the hand-authored JS entries (see wasm-extras/) and
# rewrites package.json. The package version comes from Cargo.toml.
set -eu

ROOT="$(cd "$(dirname "$0")" && pwd)"

# Start from a clean dir so stale artifacts from a previous (e.g. bundler-target)
# build don't linger — wasm-pack regenerates the dir and its .gitignore.
rm -rf "$ROOT/packages/swls-wasm"
wasm-pack build --target web --out-dir "$ROOT/packages/swls-wasm" --out-name swls_wasm
node "$ROOT/wasm-extras/finalize.mjs"

echo "swls-wasm ready at packages/swls-wasm"
