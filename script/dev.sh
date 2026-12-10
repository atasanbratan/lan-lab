#!/usr/bin/env bash
# Dev launcher (macOS/Linux): frontend dev server + teacher + N test students.
#   ./script/dev.sh [students]
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
n="${1:-1}"
(cd "$root/frontend" && [ -d node_modules ] || npm install)
cargo build -p lanlab-teacher -p lanlab-student --manifest-path "$root/Cargo.toml"
(cd "$root/frontend" && npx vite) &
vite=$!
trap 'kill $vite 2>/dev/null' EXIT
sleep 2
"$root/target/debug/lanlab-teacher" &
for i in $(seq 1 "$n"); do LANLAB_PROFILE="$i" "$root/target/debug/lanlab-student" & done
wait
