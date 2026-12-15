#!/bin/sh
# Gives a CI job read access to the private git dependencies
# (ragokan/opencode-improved and ragokan/cc-proxy) through per-repo read-only
# deploy keys, so `bun install --frozen-lockfile` can clone them over SSH.
#
#   scripts/ci-private-deps.sh           install into $HOME: keys, ssh host aliases, git url rewrites
#   scripts/ci-private-deps.sh --probe   exit 0 iff both repositories are reachable
#
# Env: OI_DEPLOY_KEY and CC_PROXY_DEPLOY_KEY hold the private keys, one per
# repository (a deploy key serves exactly one repo). The values are never
# printed. With neither secret set - forks and outside PRs, where GitHub
# withholds secrets - setup is a no-op and --probe falls back to anonymous
# HTTPS, exactly as before deploy keys existed.
#
# Each key gets its own SSH host alias pinned to it with IdentitiesOnly, and
# git rewrites the locked dependency URLs (git+https://ragokan@github.com/
# ragokan/<repo>.git#<sha> in package.json/bun.lock) to the aliases. Bun
# shells out to git for git dependencies, so the rewrite is all it takes:
#   https://ragokan@github.com/ragokan/opencode-improved.git
#     -> ssh://git@oi.github.com/ragokan/opencode-improved.git
#   https://ragokan@github.com/ragokan/cc-proxy.git
#     -> ssh://git@ccproxy.github.com/ragokan/cc-proxy.git
set -eu

mode=setup
case "${1:-}" in
  --probe) mode=probe ;;
  "") ;;
  *) echo "ci-private-deps: usage: ci-private-deps.sh [--probe]" >&2; exit 2 ;;
esac

have_keys=0
if [ -n "${OI_DEPLOY_KEY:-}" ] && [ -n "${CC_PROXY_DEPLOY_KEY:-}" ]; then
  have_keys=1
elif [ -n "${OI_DEPLOY_KEY:-}" ] || [ -n "${CC_PROXY_DEPLOY_KEY:-}" ]; then
  echo "ci-private-deps: only one deploy-key secret is set; ignoring both" >&2
fi

# write_ssh_config <dir>: the two host aliases, in a marked block so a
# re-run replaces our block instead of duplicating it.
write_ssh_config() {
  # Variables carry the wsc_ prefix: POSIX sh has no locals, and a bare
  # "tmp" here clobbered the caller's probe temp dir (ssh then got a -F
  # path under the config's temp file, which does not exist).
  wsc_dir=$1
  wsc_config="$wsc_dir/config"
  : >> "$wsc_config"
  wsc_tmp="$wsc_config.tmp.$$"
  awk '
    /^# hoorse-ci-private-deps begin$/ { skip=1 }
    /^# hoorse-ci-private-deps end$/ { skip=0; next }
    !skip { print }
  ' "$wsc_config" > "$wsc_tmp"
  {
    printf '%s\n' '# hoorse-ci-private-deps begin'
    # Global options come before the first Host block; after one, they
    # would be scoped to that host only.
    printf '%s\n' 'StrictHostKeyChecking accept-new'
    printf '%s\n' 'Host oi.github.com'
    printf '%s\n' '  HostName github.com'
    printf '%s\n' '  User git'
    printf '  IdentityFile %s/oi_deploy_key\n' "$wsc_dir"
    printf '%s\n' '  IdentitiesOnly yes'
    printf '%s\n' 'Host ccproxy.github.com'
    printf '%s\n' '  HostName github.com'
    printf '%s\n' '  User git'
    printf '  IdentityFile %s/cc_proxy_deploy_key\n' "$wsc_dir"
    printf '%s\n' '  IdentitiesOnly yes'
    printf '%s\n' '# hoorse-ci-private-deps end'
  } >> "$wsc_tmp"
  mv "$wsc_tmp" "$wsc_config"
  chmod 600 "$wsc_config"
}

write_key() {
  # write_key <path> <secret>
  printf '%s\n' "$2" > "$1"
  chmod 600 "$1"
}

reachable_https() {
  # reachable_https <repo>: anonymous probe, no credential helper, no prompt.
  GIT_TERMINAL_PROMPT=0 GIT_ASKPASS=/bin/true \
    git -c credential.helper= ls-remote --exit-code "https://github.com/ragokan/$1.git" HEAD >/dev/null 2>&1
}

if [ "$mode" = probe ]; then
  if [ "$have_keys" = 1 ]; then
    tmp=$(mktemp -d)
    trap 'rm -rf "$tmp"' EXIT HUP INT TERM
    mkdir -p "$tmp/ssh"
    chmod 700 "$tmp/ssh"
    write_key "$tmp/ssh/oi_deploy_key" "$OI_DEPLOY_KEY"
    write_key "$tmp/ssh/cc_proxy_deploy_key" "$CC_PROXY_DEPLOY_KEY"
    write_ssh_config "$tmp/ssh"
    export GIT_SSH_COMMAND="ssh -F $tmp/ssh/config -o BatchMode=yes"
    ok=0
    if git -c credential.helper= ls-remote --exit-code "ssh://git@oi.github.com/ragokan/opencode-improved.git" HEAD >/dev/null 2>&1; then
      echo "ci-private-deps: ragokan/opencode-improved reachable with its deploy key"
      ok=$((ok + 1))
    else
      echo "ci-private-deps: ragokan/opencode-improved NOT reachable with its deploy key" >&2
    fi
    if git -c credential.helper= ls-remote --exit-code "ssh://git@ccproxy.github.com/ragokan/cc-proxy.git" HEAD >/dev/null 2>&1; then
      echo "ci-private-deps: ragokan/cc-proxy reachable with its deploy key"
      ok=$((ok + 1))
    else
      echo "ci-private-deps: ragokan/cc-proxy NOT reachable with its deploy key" >&2
    fi
    [ "$ok" = 2 ]
    exit $?
  fi
  ok=0
  if reachable_https opencode-improved; then
    echo "ci-private-deps: ragokan/opencode-improved reachable anonymously (public)"
    ok=$((ok + 1))
  fi
  if reachable_https cc-proxy; then
    echo "ci-private-deps: ragokan/cc-proxy reachable anonymously (public)"
    ok=$((ok + 1))
  fi
  [ "$ok" = 2 ]
  exit $?
fi

# setup mode
if [ "$have_keys" = 0 ]; then
  echo "ci-private-deps: no deploy-key secrets set; skipping (dependencies must be reachable anonymously)"
  exit 0
fi

sshdir="$HOME/.ssh"
mkdir -p "$sshdir"
chmod 700 "$sshdir"
write_key "$sshdir/oi_deploy_key" "$OI_DEPLOY_KEY"
write_key "$sshdir/cc_proxy_deploy_key" "$CC_PROXY_DEPLOY_KEY"
write_ssh_config "$sshdir"

git config --global "url.ssh://git@oi.github.com/ragokan/opencode-improved.git.insteadOf" \
  "https://ragokan@github.com/ragokan/opencode-improved.git"
git config --global "url.ssh://git@ccproxy.github.com/ragokan/cc-proxy.git.insteadOf" \
  "https://ragokan@github.com/ragokan/cc-proxy.git"

# Pin the ssh config file explicitly for later steps: ssh reads ~/.ssh/config
# from the passwd home, which is not always $HOME, and -F works either way.
if [ -n "${GITHUB_ENV:-}" ]; then
  printf '%s\n' "GIT_SSH_COMMAND=ssh -F $sshdir/config -o BatchMode=yes" >> "$GITHUB_ENV"
fi

echo "ci-private-deps: deploy keys installed for ragokan/opencode-improved and ragokan/cc-proxy (ssh aliases oi.github.com, ccproxy.github.com)"