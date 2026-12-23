#!/bin/bash
# Install the packed plugin the way the Homebridge UI does, then load it in Homebridge.
# Uses no Bluetooth: the test settings have no diffusers.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
repo=$PWD
tmp=$(mktemp -d)
pid=
cleanup() {
  [ -z "$pid" ] || kill "$pid" 2> /dev/null || true
  rm -rf "$tmp"
}
trap cleanup EXIT

npm pack --silent --pack-destination "$tmp" > /dev/null
mkdir "$tmp/app" "$tmp/storage"
cd "$tmp/app"
echo '{"private":true}' > package.json
npm install --no-audit --no-fund --loglevel=error "$tmp"/*.tgz
plugin=$tmp/app/node_modules/homebridge-aromadd-bluetooth

cat > "$tmp/storage/config.json" << 'JSON'
{
  "bridge": { "name": "Test", "username": "0E:00:00:00:00:01", "port": 51999, "pin": "000-11-222" },
  "platforms": [{ "platform": "AromaddDiffuser", "name": "Aromadd Diffuser", "diffusers": [] }]
}
JSON
"$repo/node_modules/.bin/homebridge" -C -Q -U "$tmp/storage" -P "$plugin" > "$tmp/log" 2>&1 &
pid=$!
for _ in $(seq 40); do
  if grep -q 'is running on port' "$tmp/log" || ! kill -0 "$pid" 2> /dev/null; then break; fi
  sleep 1
done
cat "$tmp/log"
grep -q 'Initializing AromaddDiffuser platform' "$tmp/log"
grep -q 'is running on port' "$tmp/log"
if grep -iE 'error|not supported' "$tmp/log"; then exit 1; fi
echo "OK: installed and loaded"
