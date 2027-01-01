#!/bin/zsh -f
# Moves a running Trustme host to another commit: its checkout with both plugins, the instance's config, the compiled
# daemon and the web shell. Run it on the host, from a copy outside the checkout (README.md, "update.sh").
#
#   update.sh check    --commit SHA --web DIR --daemon FILE [--bundle FILE]   changes nothing
#   update.sh rehearse --commit SHA --web DIR --daemon FILE [--bundle FILE]   the steps on a copy, and what go changes
#   update.sh go       --commit SHA --web DIR --daemon FILE [--bundle FILE] [--hostname HOST]
#   update.sh rollback --commit SHA                                           back to what `go` replaced
#
# The built files come in one folder: the daemon, the web shell and the bundle, with the build's `commit` and a
# SHA256SUMS of every file. `go` backs up first, and goes back by itself when OpenCode or the daemon doesn't come up,
# when another OpenCode than `check` named runs, or on Ctrl-C. A dropped SSH connection stops neither `go` nor `rollback`: both keep a log in <root>/backups, and while
# one runs, every mode here stops with exit 3. OpenCode is stopped before its config changes, in both directions: it
# rereads opencode.json by itself, and an older plugin leaves it to the old config to ask before mail is sent.
#
# Exit codes: 0 ok, 1 failed or blocked, 2 usage, 3 stopped with nothing changed.
set -u -o pipefail; umask 077
export PATH=$PATH:/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin

usage() { sed -n '5,8s/^#   //p' $0 >&2; exit 2; }
ARGS=("$@"); MODE=${1:-}; [[ $MODE == (check|rehearse|go|rollback) ]] || usage; shift
typeset -A opt=(root $HOME/.trustme)
while (( $# )); do
  [[ $1 == --(commit|web|daemon|bundle|hostname|root) && $# -ge 2 ]] || usage
  opt[${1#--}]=$2; shift 2
done
NEW=${opt[commit]:-}; [[ $NEW =~ '^[0-9a-f]{40}$' ]] || usage
[[ $MODE == rollback || ( -n ${opt[web]:-} && -n ${opt[daemon]:-} ) ]] || usage

# `go` and `rollback` work in a session of their own, out of the terminal's reach. Ignoring its signals isn't enough: zsh's
# subshells take a hangup and Ctrl-C all the same, and a step that dies halfway counts as failed. This process waits and
# passes Ctrl-C on, which the worker acts on between two steps.
if [[ $MODE == (go|rollback) && -z ${TRUSTME_UPDATE_WORKER:-} ]]; then
  trap '' HUP
  TRUSTME_UPDATE_WORKER=1 perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV' zsh -f ${0:A} $ARGS &
  worker=$!; code=1
  trap 'print "Ctrl-C: the step under way ends first"; kill $worker' INT TERM
  while kill -0 $worker 2>/dev/null; do wait $worker; code=$?; done
  exit $code
fi

ROOT=${opt[root]:A}; CO=$ROOT/hoorse; BIN=$ROOT/bin/trustme-daemon; BK=$ROOT/backups/${NEW[1,9]}
BUNDLE=${opt[bundle]:+${opt[bundle]:A}}; FILES=${opt[daemon]:+${opt[daemon]:A:h}}
DAEMON=com.ragokan.trustme-daemon; OPENCODE=com.ragokan.trustme-opencode; DOMAIN=gui/$UID
AGENT=$HOME/Library/LaunchAgents/$OPENCODE.plist
# What bootstrap.ts writes, under the root.
LAUNCHER=home/.local/bin/claude-launcher
INSTANCE=(opencode/config/opencode/{opencode,service}.json cc-proxy/config.json launchd/$OPENCODE.plist $LAUNCHER)

say() { print -r -- "$(date +%T) $*"; }
stop() { say "STOP: $*"; exit 3; }
pid_of() { launchctl print $DOMAIN/$1 2>/dev/null | awk '$1 == "pid" && $2 == "=" { print $3; exit }'; }
code() { curl -s -m 5 -o /dev/null -w '%{http_code}' http://127.0.0.1:3739$1; }
signer() { codesign -d -r- $1 2>/dev/null | grep '^designated'; }
bun_of() { print -r -- $HOME/.cache/hoorse/tools/bun-$(<$1/scripts/bun-version.txt)/bun; }
# The OpenCode the launch agent starts; bootstrap.ts keeps it.
agent_opencode() { plutil -extract ProgramArguments.0 raw -o - $AGENT 2>/dev/null; }
# What a binary says, in a home of its own: OpenCode makes its folders there before it answers.
version_of() {
  local home=$(mktemp -d)
  env -i PATH=$PATH HOME=$home $1 --version 2>/dev/null | sed -n '1s/^\(opencode v\)\{0,1\}//p'
  rm -rf $home
}
running_version() {
  local registration=$ROOT/opencode/state/opencode/service.json
  print -r -- "user = \"opencode:$(jq -r .password $registration 2>/dev/null)\"" |
    curl -fsS -m 10 -K - "$(jq -r .url $registration 2>/dev/null)/api/info" 2>/dev/null | jq -r '.version // empty' 2>/dev/null
}
running_binary() { lsof -a -p "$(pid_of $OPENCODE)" -d txt -Fn 2>/dev/null | sed -n 's/^n//p' | head -1; }
# Sets `will`, the version that runs after the update. The new commit says which is the oldest it was tested with; a
# bundle's objects stay out of the checkout.
opencode_fits() {
  local tmp=$(mktemp -d) bin=$(agent_opencode) tested= bad=0
  will=$(version_of $bin)
  (
    export GIT_ALTERNATE_OBJECT_DIRECTORIES=$(git -C $CO rev-parse --path-format=absolute --git-path objects)
    export GIT_OBJECT_DIRECTORY=$tmp/objects; mkdir $tmp/objects
    [[ -z $BUNDLE ]] || git -C $CO bundle unbundle $BUNDLE >/dev/null 2>&1
    git -C $CO show $NEW:packages/oc-plugin/src/opencode-version.ts >$tmp/version.ts 2>/dev/null
  )
  print -r -- 'import { compareOpenCodeVersion, TESTED_OPENCODE_VERSION } from "./version";
console.log(TESTED_OPENCODE_VERSION);
process.exit(compareOpenCodeVersion(process.argv[2]) === "older" ? 1 : 0);' >$tmp/compare.ts
  tested=$($(bun_of $CO) $tmp/compare.ts "$will" 2>/dev/null) || bad=1
  rm -rf $tmp
  say "OpenCode now: $(running_version) ($(running_binary)); after: ${will:-unknown} (${bin:-no binary in $AGENT})"
  (( bad == 0 )) || say "BLOCK: OpenCode $bin is ${will:-of an unknown version}, and this commit needs ${tested:-a version it does not name} or newer"
  return $bad
}
idle() { (cd $CO && $(bun_of $CO) trustme/install/precheck.ts --root $ROOT --wait 30); }
configure() { (cd $CO && $(bun_of $CO) trustme/install/bootstrap.ts --root $ROOT); }
clean() { [[ -z $(git --no-optional-locks -C $1 status --porcelain) ]]; }

# One `go` or `rollback` at a time, whatever the commit. The kernel lets go of the lock when the worker ends, however it
# ends; the steps it starts don't inherit it. `check` and `rehearse` only look, in a subshell that lets go at once.
alone() {
  local file=$ROOT/backups/lock
  if [[ $MODE == (go|rollback) ]]; then
    mkdir -p ${file:h} && : >>$file && lock $file
  else
    [[ ! -e $file ]] || (lock $file)
  fi
  case $? in
  0) ;;
  2) local logs=($ROOT/backups/*.log(Nom[1])); stop "an update is still running, see the log $logs" ;;
  *) stop "can't lock $file: nothing changed" ;;
  esac
}
# 2 when another process has it. Without a time to wait, that is 1, as for any error.
lock() { zmodload zsh/system && zsystem flock -t 1 $1; }

# Prints to the log and the terminal through a tee that outlives the terminal.
log() {
  local pipe=$(mktemp -u $ROOT/backups/pipe.XXXXXX) file=$ROOT/backups/${NEW[1,9]}.log
  mkfifo $pipe || exit 1
  (trap '' PIPE; exec tee -a $file <$pipe) &
  tee=$!
  exec >$pipe 2>&1
  rm -f $pipe
  zshexit() { exec >&- 2>&-; wait $tee; }
  say "$MODE $NEW, log $file"
}

# The files are one build of this commit: nothing in a binary or the web shell names it.
built() {
  local file
  [[ -f $FILES/commit && $(<$FILES/commit) == $NEW ]] || { say "BLOCK: $FILES/commit doesn't name this commit"; return 1; }
  for file in ${opt[web]:A} $BUNDLE; do
    [[ $file == $FILES/* ]] || { say "BLOCK: $file isn't in $FILES"; return 1; }
  done
  (cd $FILES && shasum -a 256 -c SHA256SUMS >/dev/null 2>&1 &&
    diff <(find . -type f ! -name SHA256SUMS | sort) <(cut -c 67- SHA256SUMS | sort) >/dev/null) ||
    { say "BLOCK: the files in $FILES don't match SHA256SUMS"; return 1; }
}

check() {
  local bad=0
  built || bad=1
  [[ -f ${opt[web]}/index.html && -f ${opt[web]}/sw.js ]] || { say "BLOCK: no web shell in ${opt[web]}"; bad=1; }
  # macOS keeps the daemon's privacy grants only for the same signer.
  codesign --verify --strict ${opt[daemon]} 2>/dev/null && [[ -n $(signer $BIN) && $(signer ${opt[daemon]}) == $(signer $BIN) ]] ||
    { say "BLOCK: the new daemon isn't signed as the installed one"; bad=1; }
  clean $CO || { say "BLOCK: $CO has local changes"; bad=1; }
  if [[ -n $BUNDLE ]]; then
    git -C $CO bundle verify $BUNDLE >/dev/null 2>&1 || { say "BLOCK: $BUNDLE doesn't fit this checkout"; bad=1; }
    [[ $(git bundle list-heads $BUNDLE 2>/dev/null) == *$NEW* ]] || { say "BLOCK: $BUNDLE doesn't hold $NEW"; bad=1; }
  else
    git -C $CO cat-file -e "$NEW^{commit}" 2>/dev/null || { say "BLOCK: $NEW isn't in the checkout; pass --bundle"; bad=1; }
  fi
  (( bad )) || opencode_fits || bad=1
  say "checkout $(git -C $CO rev-parse --short=9 HEAD), daemon pid $(pid_of $DAEMON), OpenCode pid $(pid_of $OPENCODE); running now: $(idle)"
  return $bad
}

loads() { (cd $1 && $(bun_of $1) -e "await import('$1/$2/src/index.ts')") || { say "$2 doesn't load"; return 1; }; }
# <commit> <checkout>: with its dependencies and validators; both plugins must load.
move() {
  local c=$2 bun entry
  if [[ $1 == $NEW && -n $BUNDLE ]]; then
    git -C $c fetch -q $BUNDLE '+refs/heads/*:refs/remotes/release/*' || return 1
  fi
  git -C $c checkout -q --detach $1 || return 1
  bun=$(bun_of $c)
  (cd $c && BUN_INSTALL_CACHE_DIR=$HOME/.cache/hoorse/bun-install-cache $bun install --frozen-lockfile >/dev/null) ||
    { say "bun install failed"; return 1; }
  (cd $c/packages/oc-plugin && $bun run aot >/dev/null) || { say "the validators didn't build"; return 1; }
  for entry in packages/oc-plugin trustme/opencode-plugin; do
    loads $c $entry || return 1
  done
  clean $c || { say "$c has local changes"; return 1; }
}

backup() {
  mkdir -p $BK/instance $BK/daemon-home && git -C $CO rev-parse HEAD >$BK/commit &&
    cp -p $BIN $BK/trustme-daemon && cp -cpR $ROOT/web $BK/web && cp -cpR $ROOT/daemon/. $BK/daemon-home &&
    cp -p $AGENT $BK/agent.plist && save_instance $ROOT $BK/instance && : >$BK/complete
}
save_instance() { # <from> <to>
  local file
  for file in $INSTANCE; do
    [[ -e $1/$file ]] || continue
    mkdir -p $2/${file:h} && cp -p $1/$file $2/$file || return 1
  done
}

stop_opencode() {
  local i
  launchctl bootout $DOMAIN/$OPENCODE 2>/dev/null
  for i in {1..30}; do launchctl print $DOMAIN/$OPENCODE >/dev/null 2>&1 || return 0; sleep 1; done
  say "OpenCode doesn't stop"; return 1
}
opencode_up() {
  local i version
  for i in {1..60}; do
    version=$(running_version)
    [[ -n $version ]] && { say "OpenCode up: pid $(pid_of $OPENCODE), $version ($(running_binary))"; return 0; }
    sleep 1
  done
  say "OpenCode doesn't answer"; return 1
}
# What `check` named runs, from the binary in the launch agent.
opencode_right() {
  local version=$(running_version) binary=$(running_binary) wanted=$(agent_opencode)
  [[ -n $version && $version == $will && -n $binary && ${binary:A} == ${wanted:A} ]] ||
    { say "the wrong OpenCode runs: $version ($binary), not $will ($wanted)"; return 1; }
}
place_daemon() {
  local i pid=
  cp -p $1 $BIN.next && mv -f $BIN.next $BIN && launchctl kickstart -k $DOMAIN/$DAEMON || return 1
  for i in {1..60}; do pid=$(pid_of $DAEMON); [[ -n $pid && $(code /api/health) == 200 ]] && break; sleep 1; done
  [[ $(code /api/health) == 200 && $(code /api/status) == 401 ]] ||
    { say "the daemon answers $(code /api/health), and $(code /api/status) without a password"; return 1; }
  sleep 15; [[ $(pid_of $DAEMON) == $pid ]] || { say "the daemon restarted itself"; return 1; }
  say "daemon up: pid $pid"
}
# The service worker last: a page that sees the new one must find its files.
place_web() {
  rsync -a --exclude=/index.html --exclude=/sw.js $1/ $ROOT/web/ && cp $1/index.html $ROOT/web/ && cp $1/sw.js $ROOT/web/
}

forward() {
  stop_opencode && configure && opencode_up && opencode_right && place_daemon ${opt[daemon]}
}
# The old config goes back first: with either plugin it asks for at least as much. A step that fails stops none of the
# later ones: they bring OpenCode, the daemon and the web shell up again.
back() {
  local bad=0
  trap '' INT TERM
  stop_opencode || bad=1
  save_instance $BK/instance $ROOT && cp -p $BK/agent.plist $AGENT || { say "the old config didn't come back"; bad=1; }
  move $(<$BK/commit) $CO || bad=1
  if loads $CO trustme/opencode-plugin; then
    launchctl bootstrap $DOMAIN $AGENT || launchctl kickstart -k $DOMAIN/$OPENCODE
    opencode_up || bad=1
  else
    say "OpenCode stays stopped: without Trustme's plugin an agent's commands would run on this host"; bad=1
  fi
  place_daemon $BK/trustme-daemon || bad=1
  place_web $BK/web || { say "the old web shell didn't come back"; bad=1; }
  (( bad == 0 )) && say "ROLLED BACK to $(<$BK/commit)" || { say "ROLLBACK FAILED in part, see above: what was there is in $BK"; return 1; }
}
give_up() { # before anything was restarted
  trap '' INT TERM
  move $(<$BK/commit) $CO && { [[ ! -e $BK/instance/$LAUNCHER ]] || cp -p $BK/instance/$LAUNCHER $ROOT/$LAUNCHER } ||
    { say "RESULT: FAILED: $1, and the old checkout didn't come back. Nothing was restarted; what was there is in $BK"; exit 1; }
  rm -rf $BK; stop "$1; nothing was restarted"
}
interrupted() {
  trap '' INT TERM
  case $stage in
  before) rm -rf $BK; stop "interrupted: nothing changed" ;;
  checkout) give_up interrupted ;;
  live) say interrupted; back; say "RESULT: FAILED"; exit 1 ;;
  esac
}

alone
case $MODE in
check) check && say "check OK" || { say "check: BLOCKED"; exit 1; } ;;
rehearse)
  check || stop "nothing changed"
  copy=$(mktemp -d $ROOT/rehearse.XXXXXX) && cp -cpR $CO/. $copy && move $NEW $copy &&
    (cd $copy && $(bun_of $copy) trustme/install/bootstrap.ts --root $ROOT --from $copy --dry-run)
  result=$?; rm -rf $copy
  (( result == 0 )) && say "RESULT: rehearsal OK, nothing live changed" || { say "RESULT: rehearsal failed, nothing live changed"; exit 1; } ;;
rollback)
  [[ -f $BK/complete ]] || stop "no backup in $BK"
  log; back || exit 1 ;;
go)
  [[ ! -e $BK/complete ]] || stop "$BK exists: this commit was tried before"
  log
  check || stop "nothing changed"
  stage=before; trap interrupted INT TERM
  rm -rf $BK # a backup that was cut off
  idle || stop "Trustme is busy: nothing changed"
  backup || { rm -rf $BK; stop "the backup failed: nothing changed"; }
  stage=checkout
  move $NEW $CO || give_up "the new checkout doesn't work"
  # While OpenCode runs, this only puts the new Claude launcher in place, which can take a build.
  # In a subshell: Ctrl-C runs `interrupted` here, whose output must not go to /dev/null too.
  (configure) >/dev/null; code=$?
  (( code == 0 || code == 3 )) || give_up "bootstrap.ts refuses"
  # A turn may have started since.
  for i in {1..10}; do idle && break; (( i < 10 )) || give_up "Trustme stayed busy"; done
  started=$SECONDS; stage=live
  forward || { back; say "RESULT: FAILED"; exit 1; }
  place_web ${opt[web]} && say "web shell updated" || say "WARN: the web shell was not updated"
  trap - INT TERM
  if [[ -n ${opt[hostname]:-} ]]; then (cd $CO && $(bun_of $CO) trustme/install/checks.ts --root $ROOT --hostname ${opt[hostname]}); fi
  say "RESULT: OK, $((SECONDS - started)) s; the backup is $BK" ;;
esac
