#!/bin/sh
# Rebuilds the compiler for Kiln: reelc.wasm (wasm32, loaded by server/modules/run/reel/index.js) and the
# native reelc CLI. Needs the wasm32-unknown-unknown target: rustup target add wasm32-unknown-unknown
set -eu
cd "$(dirname "$0")"
cargo build --release --target wasm32-unknown-unknown --lib
cp target/wasm32-unknown-unknown/release/reelc.wasm ../server/modules/run/reel/reelc.wasm
cargo build --release --bin reelc
ls -l ../server/modules/run/reel/reelc.wasm target/release/reelc
