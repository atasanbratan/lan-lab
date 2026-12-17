#!/usr/bin/env bash
# Dev launcher (Linux): frontend dev server + teacher + N test students (service + agent each).
#   ./script/dev.sh [students]
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
n="${1:-1}"
(cd "$root/frontend" && { [ -d node_modules ] || npm install; })
cargo build -p lanlab-teacher -p lanlab-student -p lanlab-studentd --manifest-path "$root/Cargo.toml"
pids=()
trap 'kill "${pids[@]}" 2>/dev/null || true' EXIT
(cd "$root/frontend" && exec npx vite) & pids+=($!)
sleep 2
"$root/target/debug/lanlab-teacher" & pids+=($!)
for i in $(seq 1 "$n"); do
  # own IPC port / agent settings per profile; service config (pairing) kept per profile across runs
  dir="${TMPDIR:-/tmp}/lanlab-dev/studentd-$i"
  mkdir -p "$dir"
  LANLAB_PROFILE="$i" LANLAB_STUDENTD_DIR="$dir" "$root/target/debug/lanlab-studentd" console & pids+=($!)
  LANLAB_PROFILE="$i" "$root/target/debug/lanlab-student" & pids+=($!)
done
wait
