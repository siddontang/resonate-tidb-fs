#!/usr/bin/env bash
set -eu
umask 077
unset TIDB_FS_URL TIDB_FS_KEY_FILE
cd "$(dirname "$0")"
export PATH=/opt/homebrew/opt/mysql-client/bin:$PATH
S=$PWD/.state
mkdir -p "$S"
for port in 14090 19091 19092; do
  if nc -z 127.0.0.1 "$port" 2>/dev/null; then echo "Port $port is busy" >&2; exit 1; fi
done
export DRIVE9_TENANT_PROVIDER=local DRIVE9_METRICS_LISTEN=off DRIVE9_LISTEN_ADDR=127.0.0.1:19091
export DRIVE9_LOCAL_DSN='root@tcp(127.0.0.1:14090)/drive9_local?parseTime=true'
export DRIVE9_LOCAL_KEY_FILE="$S/dev-keys.json" DRIVE9_S3_DIR="$S/objects"
export DRIVE9_LOCAL_DEV_KEY_FILE="$S/dev-keys.json"
[ -e "$S/initialized" ] || export DRIVE9_LOCAL_KEY_INIT=1
tidb=${TIDB_BIN:-$HOME/.tiup/components/tidb/v9.0.0-beta.2.pre-nightly/tidb-server}
pids=()
stop(){ for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; done; wait || true; }
trap stop EXIT
trap 'exit 0' INT TERM
(cd "$S" && exec "$tidb" -host 127.0.0.1 -P 14090 -status 19092 -status-host 127.0.0.1 -store unistore -path "$S/tidb" -log-file "$S/tidb.log") >>"$S/db.out" 2>&1 &
db=$!
pids+=("$db")
for i in {1..120}; do
  kill -0 "$db"
  if mysql -uroot -h127.0.0.1 -P14090 -e 'CREATE DATABASE IF NOT EXISTS drive9_local' 2>"$S/mysql.err"; then break; fi
  sleep 1
done
kill -0 "$db"
"$S/bin/drive9-server" >"$S/drive9.log" 2>&1 &
fs=$!
pids=("$fs" "$db")
for i in {1..120}; do
  kill -0 "$fs"
  if curl -sf http://127.0.0.1:19091/healthz >/dev/null; then break; fi
  sleep 1
done
if [ ! -s "$S/api-key" ]; then
  curl -fsS -X POST http://127.0.0.1:19091/v1/provision -H 'Content-Type: application/json' -d '{}' | jq -er '.api_key | select(length>0)' >"$S/key.tmp"
  mv "$S/key.tmp" "$S/api-key"
fi
node wait-fs.mjs
touch "$S/initialized"
echo 'TiDB Filesystem is ready'
wait "$fs"
