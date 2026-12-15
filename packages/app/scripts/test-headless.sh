#!/bin/sh
# The headless sweep: see test-headless.mjs beside this file.
exec bun "$(dirname "$0")/test-headless.mjs" "$@"
