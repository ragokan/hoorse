#!/bin/sh
# The gate's scrub job: .githooks/scrub-guard.sh over the commits this one adds to what the remotes hold, with the
# private patterns file the pre-push hook reads (names of people and machines that cannot be listed publicly). Without
# that file, GitHub's runners among the hosts, the public patterns are GitHub's scrub guard's job: this skips.
# HOORSE_CI_SHA and HOORSE_CI_GIT_DIR come from the gate; the tree it runs in has no .git.
private=${HOORSE_SCRUB_PRIVATE:-$HOME/.config/hoorse/scrub-private.txt}
if [ ! -f "$private" ]; then
  echo "scrub: no private patterns file at $private; skipped (GitHub's scrub guard runs the public patterns)"
  exit 0
fi
GIT_DIR=$HOORSE_CI_GIT_DIR exec sh .githooks/scrub-guard.sh --base auto --head "$HOORSE_CI_SHA"
