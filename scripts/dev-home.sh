#!/usr/bin/env bash

default_dev_hoorse_root() {
  git rev-parse --show-toplevel 2>/dev/null || pwd
}

seed_worktree_hoorse_home() {
  local source_home="${HOORSE_DEV_SEED_HOME:-$HOME/.hoorse}"
  local target_home="$1"

  if [ ! -d "$source_home" ]; then
    echo "  Seed:    skipped (${source_home} missing)"
    return
  fi

  local seed_script
  seed_script="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/seed-dev-config.mjs"
  bun --no-env-file "$seed_script" "$source_home" "$target_home" "${HOORSE_DEV_RESET_HOME:-0}"
}

configure_dev_daemon_config() {
  if [ -z "${HOORSE_LISTEN:-}" ]; then
    return
  fi

  mkdir -p "$HOORSE_HOME"
  bun --no-env-file -e '
const fs = require("fs");
const [path, listen] = [process.argv[1], process.argv[2]];
let cfg = {};
try { cfg = JSON.parse(fs.readFileSync(path, "utf8")); } catch {}
cfg.version = cfg.version || 1;
cfg.daemon = cfg.daemon || {};
cfg.daemon.listen = listen;
cfg.daemon.cors = cfg.daemon.cors || {};
cfg.daemon.cors.allowedOrigins = ["*"];
fs.writeFileSync(path, JSON.stringify(cfg, null, 2));
' "$HOORSE_HOME/config.json" "$HOORSE_LISTEN"
}

resolve_dev_daemon_endpoint() {
  if [ -n "${HOORSE_DEV_DAEMON_ENDPOINT:-}" ]; then
    echo "$HOORSE_DEV_DAEMON_ENDPOINT"
    return
  fi

  case "${HOORSE_LISTEN:-127.0.0.1:6869}" in
    0.0.0.0:*) echo "127.0.0.1:${HOORSE_LISTEN#0.0.0.0:}" ;;
    127.0.0.1:*) echo "127.0.0.1:${HOORSE_LISTEN#127.0.0.1:}" ;;
    *) echo "$HOORSE_LISTEN" ;;
  esac
}

configure_dev_hoorse_home() {
  if [ -n "${HOORSE_HOME:-}" ]; then
    export HOORSE_HOME
    if [ -n "${HOORSE_DEV_SEED_HOME:-}" ]; then
      seed_worktree_hoorse_home "$HOORSE_HOME"
    fi
    mkdir -p "$HOORSE_HOME"
    if [ "${HOORSE_DEV_MANAGED_HOME:-0}" = "1" ] || [ -n "${HOORSE_DEV_SEED_HOME:-}" ]; then
      configure_dev_daemon_config
    fi
    return
  fi

  export HOORSE_HOME
  local dev_root
  dev_root="${HOORSE_DEV_ROOT:-$(default_dev_hoorse_root)}"
  HOORSE_HOME="$dev_root/.dev-home/hoorse-home"
  export HOORSE_DEV_MANAGED_HOME=1

  if [ -n "${HOORSE_DEV_SEED_HOME:-}" ]; then
    seed_worktree_hoorse_home "$HOORSE_HOME"
  fi

  mkdir -p "$HOORSE_HOME"
  configure_dev_daemon_config
}

configure_dev_command_env() {
  if [ -z "${HOORSE_LISTEN:-}" ]; then
    export HOORSE_LISTEN="127.0.0.1:6869"
  fi

  configure_dev_hoorse_home
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  if [ "$#" -gt 0 ]; then
    configure_dev_command_env
    exec "$@"
  fi

  configure_dev_hoorse_home
fi
