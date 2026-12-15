#!/bin/sh
# Sourced by scripts/device-test.sh and scripts/package-mobile.sh: a mirror checkout of this repo per device or
# package target, so their `nsh` builds never share the main tree's .nsh/rust workspace. NSH keeps one Rust
# workspace per app, and the targets link different crate sets (nsh.json "dependencies"), so a device build and a
# headless `nsh test` in the same checkout overwrite each other's workspace.
#
#   mirror_lock <dir>        take the lock directory <dir>, waiting while another live process holds it
#   mirror_sync <name>       rsync the working tree into $mirror (caller holds the lock for <name>)
#   mirror_artifacts         copy the mirror's artifacts/ back into the main tree's
#   ios_simulator_udid <name> the UDID of the available iOS simulator named <name> on this host (none: no output, failure)
#
# The mirror keeps its own .nsh/ and Rust target/ between runs (they are excluded, so never deleted). node_modules
# at both levels and the sibling client are links to the source checkout. .secrets/ is not copied; callers that need it
# read it from $root.
mirror_root="${HOORSE_NSH_MIRRORS:-$HOME/.cache/hoorse/nsh-mirrors}"

# A lock is a directory holding its owner's pid: a directory whose owner has died is removed. The callers release it.
mirror_lock() {
  while ! mkdir "$1" 2>/dev/null; do
    holder=$(cat "$1/pid" 2>/dev/null || true)
    if [ -n "$holder" ] && ! kill -0 "$holder" 2>/dev/null; then rm -rf "$1"; continue; fi
    sleep 3
  done
  echo $$ > "$1/pid"
}

mirror_sync() {
  (cd "$root" && bun run prepare:protocol) || return
  # Each target needs its own sibling client: different targets can build from different worktrees at once.
  mirror="$mirror_root/$1/app"
  mkdir -p "$mirror"
  rsync -a --delete \
    --exclude /.git --exclude .nsh/ --exclude target/ --exclude /node_modules --exclude /artifacts/ \
    --exclude /.reference/ --exclude /.secrets/ --exclude /spike/ --exclude .DS_Store \
    "$root/" "$mirror/"
  ln -sfn "$root/node_modules" "$mirror/node_modules"
  ln -sfn "$(dirname "$root")/client" "$mirror/../client"
  ln -sfn "$root/../../node_modules" "$mirror/../node_modules"
  mkdir -p "$mirror/artifacts"
  # A dependency change (nsh.json, nsh.lock, a crate's Cargo.toml) leaves the mirror's generated Cargo.lock with
  # the old pins, which can fail to resolve (a newly linked crate's exact pin). Drop it so the build resolves again.
  for app in "$mirror" "$mirror/native/harness"; do
    [ -f "$app/nsh.json" ] || continue
    sum=$(cat "$app/nsh.json" "$app/nsh.lock" "$mirror"/native/*/Cargo.toml "$mirror"/ext/*/Cargo.toml 2>/dev/null | shasum | cut -d' ' -f1)
    if [ "$(cat "$app/.nsh/deps.sha" 2>/dev/null)" != "$sum" ]; then
      rm -f "$app/.nsh/rust/Cargo.lock"
      mkdir -p "$app/.nsh" && echo "$sum" >"$app/.nsh/deps.sha"
    fi
  done
}

mirror_artifacts() {
  [ -d "$mirror/artifacts" ] && rsync -a "$mirror/artifacts/" "$root/artifacts/" || true
}

# A path given relative to the caller's directory or inside $root, as the same path inside the mirror.
mirror_path() {
  case "$1" in
    /*) abs=$1 ;;
    *) abs="$(pwd)/$1" ;;
  esac
  case "$abs" in
    "$root"/*) echo "${abs#"$root"/}" ;;
    *) echo "$1" ;;
  esac
}

# The UDID of the available iOS simulator named $1 on this host. Prints nothing and fails when there is none.
ios_simulator_udid() {
  xcrun simctl list devices -j | python3 -c 'import json, sys
want = sys.argv[1]
for devices in json.load(sys.stdin)["devices"].values():
    for device in devices:
        if device.get("name") == want and device.get("isAvailable"):
            print(device["udid"])
            raise SystemExit
' "$1"
}
