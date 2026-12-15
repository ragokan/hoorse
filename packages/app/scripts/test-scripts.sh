#!/bin/sh
# The app's script checks: the Node tests beside the scripts (channel, icons, package fakes, the
# sweep's own classification and timing parser) and the shell test for the package scripts'
# --local option. Run from packages/app, through rb.sh when another host is wanted.
set -e
cd "$(dirname "$0")/.."
node --test scripts/*.test.mjs
sh scripts/package-local-test.sh
