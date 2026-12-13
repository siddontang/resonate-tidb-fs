#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")"
umask 077
for port in 19093 19094; do
  if nc -z 127.0.0.1 "$port" 2>/dev/null; then echo "Port $port is busy" >&2; exit 1; fi
done
pids=()
stop(){ for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; done; wait || true; }
trap stop EXIT
trap 'exit 0' INT TERM
if [ "${1:-}" != "--storage-running" ]; then
  ./storage.sh &
  storage=$!
  pids+=("$storage")
  for i in {1..180}; do
    kill -0 "$storage"
    if [ -s .state/api-key ] && curl -fs http://127.0.0.1:19091/healthz >/dev/null; then break; fi
    sleep 1
  done
fi
node wait-fs.mjs
target/debug/resonate-server-tidbfs >.state/engine.log 2>&1 &
engine=$!
pids+=("$engine")
for i in {1..100}; do
  kill -0 "$engine"
  if curl -fs http://127.0.0.1:19093/console/ >/dev/null; then break; fi
  sleep .2
done
if [ ! -f .state/seeded ]; then
  node seed.mjs
  touch .state/seeded
fi
node app.mjs &
web=$!
pids+=("$web")
wait "$web"
