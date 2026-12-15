#!/usr/bin/env bash
set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
export PATH="$ROOT_DIR/node_modules/.bin:$PATH"

source "$SCRIPT_DIR/dev-home.sh"

export HOORSE_LISTEN="${HOORSE_LISTEN:-127.0.0.1:6869}"
configure_dev_hoorse_home

echo "══════════════════════════════════════════════════════"
echo "  Hoorse Dev Daemon"
echo "══════════════════════════════════════════════════════"
echo "  Home:    ${HOORSE_HOME}"
echo "  Listen:  ${HOORSE_LISTEN}"
echo "══════════════════════════════════════════════════════"

export HOORSE_CORS_ORIGINS="${HOORSE_CORS_ORIGINS:-*}"
export HOORSE_NODE_INSPECT="${HOORSE_NODE_INSPECT:---inspect=0}"

exec bun run --cwd "$ROOT_DIR" dev:server:watch
