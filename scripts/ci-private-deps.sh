#!/bin/sh
# Gives a CI job read access to the private git dependency ragokan/cc-proxy, which
# packages/oc-plugin pins, through its read-only deploy key, so
# `bun install --frozen-lockfile` can clone it over SSH.
#
#   scripts/ci-private-deps.sh           install into $HOME: key, ssh host alias, git url rewrite
#   scripts/ci-private-deps.sh --probe   exit 0 iff the repository is reachable
#
# Env: CC_PROXY_DEPLOY_KEY holds the private key. The value is never printed.
# Without the secret - forks and outside PRs, where GitHub withholds secrets -
# setup is a no-op and --probe falls back to anonymous HTTPS.
#
# The key gets its own SSH host alias pinned to it with IdentitiesOnly, and git
# rewrites the locked dependency URL (git+https://ragokan@github.com/ragokan/
# cc-proxy.git#<sha> in package.json/bun.lock) to the alias. Bun shells out to
# git for git dependencies, so the rewrite is all it takes:
#   https://ragokan@github.com/ragokan/cc-proxy.git
#     -> ssh://git@ccproxy.github.com/ragokan/cc-proxy.git
set -eu

mode=setup
case "${1:-}" in
  --probe) mode=probe ;;
  "") ;;
  *) echo "ci-private-deps: usage: ci-private-deps.sh [--probe]" >&2; exit 2 ;;
esac

have_key=0
[ -n "${CC_PROXY_DEPLOY_KEY:-}" ] && have_key=1

# write_ssh_config <dir>: the host alias, in a marked block so a re-run
# replaces our block instead of duplicating it.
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

if [ "$mode" = probe ]; then
  if [ "$have_key" = 1 ]; then
    tmp=$(mktemp -d)
    trap 'rm -rf "$tmp"' EXIT HUP INT TERM
    mkdir -p "$tmp/ssh"
    chmod 700 "$tmp/ssh"
    write_key "$tmp/ssh/cc_proxy_deploy_key" "$CC_PROXY_DEPLOY_KEY"
    write_ssh_config "$tmp/ssh"
    export GIT_SSH_COMMAND="ssh -F $tmp/ssh/config -o BatchMode=yes"
    if git -c credential.helper= ls-remote --exit-code "ssh://git@ccproxy.github.com/ragokan/cc-proxy.git" HEAD >/dev/null 2>&1; then
      echo "ci-private-deps: ragokan/cc-proxy reachable with its deploy key"
      exit 0
    fi
    echo "ci-private-deps: ragokan/cc-proxy NOT reachable with its deploy key" >&2
    exit 1
  fi
  # Anonymous probe, no credential helper, no prompt.
  if GIT_TERMINAL_PROMPT=0 GIT_ASKPASS=/bin/true \
    git -c credential.helper= ls-remote --exit-code "https://github.com/ragokan/cc-proxy.git" HEAD >/dev/null 2>&1; then
    echo "ci-private-deps: ragokan/cc-proxy reachable anonymously (public)"
    exit 0
  fi
  exit 1
fi

# setup mode
if [ "$have_key" = 0 ]; then
  echo "ci-private-deps: no deploy-key secret set; skipping (cc-proxy must be reachable anonymously)"
  exit 0
fi

sshdir="$HOME/.ssh"
mkdir -p "$sshdir"
chmod 700 "$sshdir"
write_key "$sshdir/cc_proxy_deploy_key" "$CC_PROXY_DEPLOY_KEY"
write_ssh_config "$sshdir"

git config --global "url.ssh://git@ccproxy.github.com/ragokan/cc-proxy.git.insteadOf" \
  "https://ragokan@github.com/ragokan/cc-proxy.git"

# Pin the ssh config file explicitly for later steps: ssh reads ~/.ssh/config
# from the passwd home, which is not always $HOME, and -F works either way.
if [ -n "${GITHUB_ENV:-}" ]; then
  printf '%s\n' "GIT_SSH_COMMAND=ssh -F $sshdir/config -o BatchMode=yes" >> "$GITHUB_ENV"
fi

echo "ci-private-deps: deploy key installed for ragokan/cc-proxy (ssh alias ccproxy.github.com)"