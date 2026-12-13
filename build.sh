#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")"
export PATH=/opt/homebrew/opt/rustup/bin:$PATH
mkdir -p -m 700 .state/bin
chmod 700 .state
app=$PWD
(cd "${DRIVE9_SOURCE:-../drive9}" && go build -o "$app/.state/bin/drive9-server" ./cmd/drive9-server)
(cd ../resonate/impl/sdk/ts && npm ci --ignore-scripts --no-audit --no-fund && npm run build)
cargo build --locked
