#!/bin/bash
# Runs the Trustme Mac installer on a Mac, under the host's GUI lock when the train's config names that host.
# Set TRUSTME_GUI_LOCK_HOST and TRUSTME_GUI_LOCK (a lock directory name under ~/.local/state) outside the repo
# to wrap a host whose GUI work must hold a shared lock (Hoorse Beta's train does the same for its Mac installer).
# usage (on the target Mac): trustme-mac-run.sh <stage dir>
set -u
STAGE=${1:?stage dir}
if [ -n "${TRUSTME_GUI_LOCK:-}" ] && [ "${TRUSTME_GUI_LOCK_HOST:-}" = "$(hostname -s)" ] && [ "${PROBE:-0}" != 1 ]; then
  LOCK="$HOME/.local/state/$TRUSTME_GUI_LOCK"
  HOLDER="Trustme train ($(hostname -s)) since $(date '+%F %T') pid $$"
  mkdir -p "$HOME/.local/state"
  mkdir "$LOCK" 2>/dev/null || { echo "FAIL $TRUSTME_GUI_LOCK held: $(cat "$LOCK/holder" 2>/dev/null)"; echo "== result: FAIL"; exit 9; }
  printf '%s\n' "$HOLDER" > "$LOCK/holder"
  trap '[ "$(cat "$LOCK/holder" 2>/dev/null)" = "$HOLDER" ] && rm -rf "$LOCK"' EXIT
  echo "lock: $HOLDER"
fi
zsh "$STAGE/trustme-mac.zsh" "$STAGE"
