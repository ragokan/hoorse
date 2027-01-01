#!/bin/sh
# The app's script checks: the Node tests beside the scripts (channel, icons, package fakes, the
# sweep's own classification and timing parser), the shell test for the package scripts'
# --local option, and the controls' pointer cursors (needs nsh on PATH). Run from packages/app,
# through rb.sh when another host is wanted.
set -e
cd "$(dirname "$0")/.."
node --test scripts/*.test.mjs
sh scripts/package-local-test.sh
# The cursor check builds the headless runner (10 minutes on GitHub's cold job against ~90 s for the rest), so GitHub
# skips it; the local gate runs it.
[ -n "${GITHUB_ACTIONS:-}" ] || node scripts/check-cursors.mjs
