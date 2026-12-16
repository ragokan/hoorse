#!/bin/sh
# Reintroduction guard: refuse a pushed range that adds old personal infrastructure values
# (scrub-patterns.txt) or anything gitleaks flags. Used by .githooks/pre-push and by the
# scrub-guard job in .github/workflows/ci.yml.
#
#   scrub-guard.sh --base auto|<sha> --head <sha>
#   scrub-guard.sh --pre-push <remote> <url>      (reads Git's pre-push update lines on stdin)
#   scrub-guard.sh --patterns                     (print the pattern file path)
#
# A private pattern file outside the repo (HOORSE_SCRUB_PRIVATE, default
# ~/.config/hoorse/scrub-private.txt) adds names that must not be listed publicly.
#
# Requires gitleaks 8.30+ (on PATH, in /opt/homebrew/bin or /usr/local/bin, or $GITLEAKS).
set -eu

script_dir=$(dirname -- "$0")
case "$script_dir" in /*) ;; *) script_dir="./$script_dir" ;; esac
hook_dir=$(cd -- "$script_dir" && pwd)
patterns_file="$hook_dir/scrub-patterns.txt"
[ -f "$patterns_file" ] || { echo "scrub-guard: missing $patterns_file" >&2; exit 2; }

die() { echo "scrub-guard: $*" >&2; exit 1; }

find_gitleaks() {
  if [ -n "${GITLEAKS:-}" ] && [ -x "$GITLEAKS" ]; then printf '%s\n' "$GITLEAKS"; return 0; fi
  if command -v gitleaks >/dev/null 2>&1; then command -v gitleaks; return 0; fi
  for candidate in /opt/homebrew/bin/gitleaks /usr/local/bin/gitleaks "$HOME/.local/bin/gitleaks"; do
    if [ -x "$candidate" ]; then printf '%s\n' "$candidate"; return 0; fi
  done
  return 1
}

# The base for a branch with no known previous remote tip: pick the remote-tracking ref with
# the smallest "commits not already there" (A..head), so only the branch's own commits are
# checked and an old local-only branch can never hide history.
best_base() {
  head=$1
  best=""
  best_count=-1
  for cand in $(git for-each-ref --format='%(objectname)' refs/remotes/ 2>/dev/null | sort -u); do
    [ "$cand" = "$head" ] && continue
    git cat-file -e "$cand^{commit}" 2>/dev/null || continue
    count=$(git rev-list --count "$cand..$head" 2>/dev/null) || continue
    if [ -z "$best" ] || [ "$count" -lt "$best_count" ]; then
      best=$cand
      best_count=$count
    fi
    [ "$count" -eq 0 ] && break
  done
  printf '%s' "$best"
}

check_range() {
  base=$1
  head=$2
  head=$(git rev-parse --verify "$head^{commit}") || die "not a commit: $head"
  if [ "$base" = "auto" ]; then
    base=$(best_base "$head")
  elif [ -n "$base" ]; then
    base=$(git rev-parse --verify "$base^{commit}") || die "not a commit: $base"
  fi
  revspec=$head
  if [ -n "$base" ] && [ "$base" != "$head" ]; then
    revspec="$base..$head"
  fi
  count=$(git rev-list --count "$revspec")
  echo "scrub-guard: checking $revspec ($count commit(s))" >&2
  if [ "$count" -eq 0 ]; then
    echo "scrub-guard: clean (nothing new)" >&2
    return 0
  fi

  gitleaks_bin=$(find_gitleaks) || die "gitleaks not found; install gitleaks 8.30+ (brew install gitleaks) or set GITLEAKS=/path/to/gitleaks"
  echo "scrub-guard: gitleaks on $revspec" >&2
  # Use the repo's own gitleaks config (default rules plus the test-fixture
  # allowlist) when one is present, instead of relying on discovery from cwd.
  gitleaks_config=""
  if [ -f "$hook_dir/../.gitleaks.toml" ]; then
    gitleaks_config="--config=$hook_dir/../.gitleaks.toml"
  fi
  # --first-parent -m diffs merges against their first parent too, so content brought in by
  # merging an old branch is scanned.
  if ! "$gitleaks_bin" git --no-banner --redact --exit-code 1 $gitleaks_config \
      --log-opts="$revspec --first-parent -m"; then
    die "gitleaks found a secret in $revspec; refusing"
  fi

  tmp_patterns=$(mktemp)
  tmp_allowed=$(mktemp)
  tmp_added=$(mktemp)
  tmp_clean=$(mktemp)
  tmp_sed=$(mktemp)
  tmp_hits=$(mktemp)
  trap 'rm -f "$tmp_patterns" "$tmp_allowed" "$tmp_added" "$tmp_clean" "$tmp_sed" "$tmp_hits"' EXIT HUP INT TERM
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in
      ''|'#'*) continue ;;
      '!'*) printf '%s\n' "${line#!}" >> "$tmp_allowed" ;;
      *) printf '%s\n' "$line" >> "$tmp_patterns" ;;
    esac
  done < "$patterns_file"
  [ -s "$tmp_patterns" ] || die "no patterns found in $patterns_file"
  # Names of people and machines can't go in the public file, so a private file outside the
  # repo adds them, in the same format. CI has none; local pushes through the pre-push hook do.
  private_file=${HOORSE_SCRUB_PRIVATE:-$HOME/.config/hoorse/scrub-private.txt}
  if [ -f "$private_file" ]; then
    while IFS= read -r line || [ -n "$line" ]; do
      case "$line" in
        ''|'#'*) continue ;;
        '!'*) printf '%s\n' "${line#!}" >> "$tmp_allowed" ;;
        *) printf '%s\n' "$line" >> "$tmp_patterns" ;;
      esac
    done < "$private_file"
  fi

  # Added lines of every commit in the range, including merge diffs against the first parent.
  git log -p -m --first-parent --format='commit %H' "$revspec" |
    awk '/^commit [0-9a-f]+$/ { c = substr($0, 8, 12); next } /^\+\+\+ / { next } /^\+/ { print c " " substr($0, 2) }' > "$tmp_added"

  if [ -s "$tmp_allowed" ]; then
    : > "$tmp_sed"
    while IFS= read -r allow; do
      printf 's/%s//g\n' "$allow" >> "$tmp_sed"
    done < "$tmp_allowed"
    sed -E -f "$tmp_sed" "$tmp_added" > "$tmp_clean"
  else
    cp "$tmp_added" "$tmp_clean"
  fi

  if grep -En -f "$tmp_patterns" "$tmp_clean" > "$tmp_hits"; then
    echo "scrub-guard: old personal infrastructure pattern(s) found in added lines:" >&2
    head -20 "$tmp_hits" >&2
    die "refusing $revspec"
  elif [ $? -gt 1 ]; then
    die "pattern grep failed"
  fi
  echo "scrub-guard: clean ($count commit(s) checked)" >&2
}

case "${1:-}" in
  --base)
    [ $# -eq 4 ] && [ "$3" = "--head" ] || die "usage: scrub-guard.sh --base auto|<sha> --head <sha>"
    check_range "$2" "$4"
    ;;
  --head)
    [ $# -eq 2 ] || die "usage: scrub-guard.sh --head <sha>"
    check_range auto "$2"
    ;;
  --pre-push)
    status=0
    while read -r local_ref local_sha remote_ref remote_sha; do
      [ -n "${local_sha:-}" ] || continue
      case "$local_sha" in 0000000000000000000000000000000000000000) continue ;; esac
      head=$(git rev-parse --verify "$local_sha^{commit}" 2>/dev/null) || continue
      base=""
      if [ -n "${remote_sha:-}" ] && [ "$remote_sha" != "0000000000000000000000000000000000000000" ] &&
         git cat-file -e "$remote_sha^{commit}" 2>/dev/null; then
        base=$(git rev-parse --verify "$remote_sha^{commit}")
      else
        base=$(best_base "$head")
      fi
      if [ -n "$base" ] && [ "$base" = "$head" ]; then
        echo "scrub-guard: $local_ref has nothing new; ok" >&2
        continue
      fi
      if ! ( check_range "$base" "$head" ); then
        echo "scrub-guard: refused push of $local_ref to $remote_ref ($head)" >&2
        status=1
      fi
    done
    exit "$status"
    ;;
  --patterns)
    printf '%s\n' "$patterns_file"
    ;;
  *)
    die "usage: scrub-guard.sh --base auto|<sha> --head <sha> | --pre-push | --patterns"
    ;;
esac
