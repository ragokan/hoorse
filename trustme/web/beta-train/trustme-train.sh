#!/bin/bash
# Trustme train: builds, signs, verifies and installs Trustme (Mac app, Android APK, iOS IPA) from one commit.
# Trustme-only: it never builds, replaces, quits or touches Hoorse, Hoorse Beta, their daemons or their data.
#
#   trustme-train.sh [--dry-run | --guards-only] <sha> [<n>]
#
# <n> is the beta number (--beta-build n: the beta train's version, build 1_00_<minor>_<patch>_<nn>). Omitted: the stable
# train's version and build. Both come from the commit's own channel.mjs and nsh.json, never from constants. A real run takes a lock, builds in own worktrees,
# signs on the sign host, verifies, installs, and writes a receipt; --dry-run builds and probes without installing;
# --guards-only stops after the guards and preflight. Nothing heavy runs on the build host's local machine: Apple and
# Android builds run on TRUSTME_BUILD_HOST through rb.sh, signing and verification on TRUSTME_SIGN_HOST (this Mac by
# default, where the identities, keystore and adb live).
#
# Install policy:
#  - Mac: Trustme.app replaces the old app in place (same bundle id com.ragokan.trustme.nsh and data folder). The data
#    folder is archived first, the previous app is moved to a backup (last 3 kept), a running Trustme is quit
#    gracefully and relaunched; a quit app stays quit. Never downgrades. Never touches another app.
#  - Android: adb install -r only, never uninstall. When com.ragokan.trustme.nsh is already installed the installed
#    APK's signing certificate is compared with the new APK's first; a mismatch refuses and leaves the old app
#    untouched (ask the manager). firstInstallTime must stay the same.
#  - iOS: the IPA is built, signed and verified; this train NEVER installs it on the iPad (never unlocks the iPad).
#
# Configuration: the host-specific values are NOT in this repository. TRUSTME_TRAIN_ENV (default
# ~/.config/hoorse/trustme-train.env) is sourced if present; missing required values make the guards refuse.
# See trustme/web/beta-train/README.md for every variable and an example file.
set -u -o pipefail
TOOLS=$(cd "$(dirname "$0")" && pwd)
CONFIG=${TRUSTME_TRAIN_ENV:-$HOME/.config/hoorse/trustme-train.env}
if [ -f "$CONFIG" ]; then
  # shellcheck disable=SC1090
  set -a; source "$CONFIG"; set +a
fi
ST=${TRUSTME_STATE:-$HOME/.local/state/trustme-train}
REPO=${TRUSTME_REPO:-$HOME/coding/hoorse}
RB=${RB:-$HOME/.local/state/hoorse/rb.sh}
export RB_NSH=${RB_NSH:-nightly-ec27ee3}
BUILD_HOST=${TRUSTME_BUILD_HOST:-}
SIGN_HOST=${TRUSTME_SIGN_HOST:-$(hostname -s)}
WT_APPLE=${TRUSTME_WT_APPLE:-$HOME/coding/wt/trustme-train-apple}
WT_ANDROID=${TRUSTME_WT_ANDROID:-$HOME/coding/wt/trustme-train-android}
SSHO="-o BatchMode=yes -o ConnectTimeout=8"
REFUSALS=""
usage() { echo "usage: trustme-train.sh [--dry-run | --guards-only] <sha> [<n>]" >&2; exit 2; }
die() { echo "trustme-train: $*" >&2; exit 1; }
cap() { perl -e 'alarm shift; exec @ARGV' "$@"; }

DRY=0; GUARDS=0
while [ $# -gt 0 ]; do case $1 in --dry-run) DRY=1; shift;; --guards-only) GUARDS=1; shift;; -*) usage;; *) break;; esac; done
[ $DRY = 0 ] || [ $GUARDS = 0 ] || usage
[ $# -ge 1 ] && [ $# -le 2 ] || usage
SOFT=$((DRY + GUARDS))
[ -d "$REPO/.git" ] || [ -f "$REPO/.git" ] || die "no git repository at $REPO (set TRUSTME_REPO or TRUSTME_TRAIN_ENV)"
if [ "${TRUSTME_TRAIN_FETCH:-0}" = 1 ]; then
  cap 90 git -C "$REPO" fetch --quiet origin '+refs/heads/main:refs/remotes/origin/main' '+refs/heads/beta/*:refs/remotes/origin/beta/*' 2>&1 \
    || echo "warn: git fetch origin failed; using the refs fetched last time"
fi
SHA=$(git -C "$REPO" rev-parse --verify --quiet "$1^{commit}") || die "not a commit in $REPO: $1"
SHORT=${SHA:0:10}
if [ $# -eq 2 ]; then
  case "$2" in ''|*[!0-9]*) usage;; esac
  N=$((10#$2)); [ "$N" -ge 1 ] && [ "$N" -le 99 ] || usage
  LABEL=$N; FLAGS="--beta-build $N"
else
  N=""; LABEL=stable; FLAGS=""
fi
# The commit's channel.mjs and nsh.json, out of git into a private directory, say the version and build (channel.mjs
# runs its main only when argv[1] is its own resolved path, hence pwd -P).
VT=$(mktemp -d "${TMPDIR:-/tmp}/trustme-train-version.XXXXXX") && VT=$(cd "$VT" && pwd -P) || die "no temp dir"
git -C "$REPO" archive "$SHA" packages/app/scripts/channel.mjs packages/app/nsh.json | tar -x -C "$VT" \
  || { rm -rf "$VT"; die "$SHORT has no packages/app/scripts/channel.mjs and packages/app/nsh.json"; }
VERSION=$(node "$VT/packages/app/scripts/channel.mjs" trustme --get version $FLAGS) && BUILD=$(node "$VT/packages/app/scripts/channel.mjs" trustme --get build $FLAGS)
VRC=$?; rm -rf "$VT"
[ $VRC = 0 ] && [[ $VERSION =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] && [[ $BUILD =~ ^[0-9]{9,10}$ ]] \
  || die "channel.mjs of $SHORT gives no Trustme version and build ($VERSION / $BUILD)"
SUFFIX=""; [ $DRY = 1 ] && SUFFIX="$SUFFIX-dry"; [ $GUARDS = 1 ] && SUFFIX="$SUFFIX-guards"
TRAIN=${TRUSTME_TRAIN_DIR:-$ST/$LABEL$SUFFIX}
echo "== Trustme $LABEL train $SHORT ($(date '+%F %T %z')) version $VERSION build $BUILD $([ $DRY = 1 ] && echo 'DRY RUN' || echo '')"

# ---------------------------------------------------------------- guards
echo "== guards"
refuse() { if [ $SOFT = 1 ]; then echo "WOULD REFUSE (a real run stops here): $*"; REFUSALS="$REFUSALS; $*"; else die "$*"; fi; }
ONREF=""
for ref in refs/remotes/origin/main $(git -C "$REPO" for-each-ref --format='%(refname)' refs/remotes/origin/beta/); do
  git -C "$REPO" rev-parse --verify --quiet "$ref" >/dev/null || continue
  if git -C "$REPO" merge-base --is-ancestor "$SHA" "$ref"; then ONREF=${ref#refs/remotes/}; break; fi
done
if [ -n "$ONREF" ]; then echo "ok   $SHORT is on $ONREF"; else refuse "$SHORT is not on origin/main or any origin/beta/* branch (push it first)"; fi
gate=""
for f in "$HOME/.local/state/hoorse/logs/full-${SHORT}.log" "$HOME/.local/state/hoorse/logs/air-${SHORT}.log"; do
  if [ -s "$f" ] && [ "$(grep '^result:' "$f" | tail -n 1)" = "result: pass" ] && grep -q "$SHA" "$f"; then gate="local gate receipt $f"; break; fi
done
if [ -z "$gate" ]; then
  for f in "$HOME/.local/state/hoorse-ci/$SHA"/*/summary.txt; do
    if [ -f "$f" ] && [ "$(grep '^result:' "$f" | tail -n 1)" = "result: pass" ]; then gate="local ci-local summary $f"; break; fi
  done
fi
if [ -n "$gate" ]; then echo "ok   green gate: $gate"; else refuse "no green gate for $SHORT (a local gate receipt naming the full sha is required)"; fi

need() { if eval "$2" >/dev/null 2>&1; then echo "ok   $1"; else refuse "preflight: $1 failed"; fi; }
need "rb.sh at $RB" "[ -x '$RB' ]"
need "build host reachable ($BUILD_HOST)" "[ -n '$BUILD_HOST' ] && cap 20 ssh $SSHO '$BUILD_HOST' true"
need "sign host is this Mac ($SIGN_HOST = $(hostname -s))" "[ '$SIGN_HOST' = '$(hostname -s)' ]"
need "Developer ID identity on the sign host" "[ -n '${TRUSTME_DEV_ID:-}' ] && security find-identity -v -p codesigning | grep -q '${TRUSTME_DEV_ID:-NONE}'"
need "Apple team and wildcard development profile" "[ -n '${TRUSTME_TEAM:-}' ] && [ -s '${TRUSTME_IOS_PROFILE:-/nonexistent}' ] && [ -n '${TRUSTME_IOS_IDENTITY:-}' ]"
need "Android release keystore and password file" "[ -s '${TRUSTME_KEYSTORE:-/nonexistent}' ] && [ -s '${TRUSTME_KEY_PASS_FILE:-/nonexistent}' ] && [ -n '${TRUSTME_KEY_ALIAS:-}' ]"
need "Firebase config (google-services.json with a com.ragokan.trustme.nsh client)" "[ -s '${TRUSTME_FIREBASE:-/nonexistent}' ]"
need "xcodebuild actool (Dark-style icon compile/check)" "xcrun --find actool"
if [ $GUARDS = 0 ]; then
  need "Mac install hosts configured" "[ -n '${TRUSTME_MAC_HOSTS:-}' ]"
  need "Android install serials configured" "[ -n '${TRUSTME_ANDROID_SERIALS:-}' ]"
fi
if [ $GUARDS = 1 ]; then
  if [ -n "$REFUSALS" ]; then echo "== guards only: a real run would refuse:${REFUSALS#;}"; else echo "== guards only: a real run would pass the guards"; fi
  exit 0
fi
[ -n "$REFUSALS" ] && die "refusals:${REFUSALS#;}"
LOCK=""; ME=""; FIREBASE_REMOTE=""
cleanup() {
  [ -n "$FIREBASE_REMOTE" ] && cap 20 ssh $SSHO "$BUILD_HOST" "rm -f -- '$FIREBASE_REMOTE'" 2>/dev/null
  [ -n "$LOCK" ] && [ "$(cat "$LOCK/holder" 2>/dev/null)" = "$ME" ] && rm -rf "$LOCK"
  return 0
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
if [ "$DRY" = 0 ]; then
  LOCK=$ST/train.lock; ME="trustme-train $SHORT $LABEL pid=$ since $(date '+%F %T')"
  mkdir -p "$ST"
  if ! mkdir "$LOCK" 2>/dev/null; then
    hp=$(grep -oE 'pid=[0-9]+' "$LOCK/holder" 2>/dev/null | head -n 1 | cut -d= -f2)
    if [ -n "$hp" ] && ! kill -0 "$hp" 2>/dev/null; then rm -rf "$LOCK"; mkdir "$LOCK" 2>/dev/null || die "lock race"; else die "another Trustme train is running: $(cat "$LOCK/holder" 2>/dev/null)"; fi
  fi
  echo "$ME" > "$LOCK/holder"
fi
rm -rf "$TRAIN/receipts" "$TRAIN/logs" "$TRAIN/final" "$TRAIN/unsigned" "$TRAIN/signed" "$TRAIN/stage" || die "cannot clear $TRAIN"
mkdir -p "$TRAIN/receipts" "$TRAIN/logs" "$TRAIN/unsigned" "$TRAIN/signed" "$TRAIN/final" "$TRAIN/stage" || die "cannot make $TRAIN"
exec > >(tee -a "$TRAIN/receipts/train.log") 2>&1
T0=$(date +%s)

phase() { # <name> <cmd...>
  local name=$1 s e rc; shift
  s=$(date +%s); "$@" > "$TRAIN/logs/$name.log" 2>&1; rc=$?; e=$(date +%s)
  printf '%s rc=%s seconds=%s start=%s end=%s\n' "$name" "$rc" "$((e-s))" "$(date -r "$s" +%T)" "$(date -r "$e" +%T)" > "$TRAIN/receipts/time-$name.txt"
  echo "$rc" > "$TRAIN/receipts/rc-$name"; return "$rc"
}
rc_of() { cat "$TRAIN/receipts/rc-$1" 2>/dev/null || echo "-"; }
secs_of() { sed -n 's/.*seconds=\([0-9]*\).*/\1/p' "$TRAIN/receipts/time-$1.txt" 2>/dev/null | head -n 1; }

# ---------------------------------------------------------------- worktrees
ensure_wt() { # <path>
  local path=$1
  if git -C "$path" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    [ -z "$(git -C "$path" status --porcelain 2>/dev/null)" ] || { echo "worktree $path is dirty; refusing" >&2; return 1; }
    [ "$(git -C "$path" rev-parse HEAD)" = "$SHA" ] || git -C "$path" checkout -q --detach "$SHA" || return 1
  else
    git -C "$REPO" worktree add --detach "$path" "$SHA" >/dev/null 2>&1 || return 1
  fi
  [ "$(git -C "$path" rev-parse HEAD)" = "$SHA" ]
}
echo "== worktrees"
ensure_wt "$WT_APPLE" && ensure_wt "$WT_ANDROID" || die "cannot prepare the Trustme worktrees"

# ---------------------------------------------------------------- builds (unsigned on the build host, via rb.sh)
echo "== build unsigned apps on $BUILD_HOST $(date '+%T')"
echo "$SHA" > "$TRAIN/SOURCE_SHA"
# Stage the Firebase config on the build host as a temp file (removed by our trap); never copied into a checkout.
if [ -s "${TRUSTME_FIREBASE:-}" ]; then
  FIREBASE_REMOTE=$(cap 30 ssh $SSHO "$BUILD_HOST" 'umask 077; f=$(mktemp "${TMPDIR:-/tmp}/trustme-train-firebase.XXXXXX") && cat > "$f" && printf "%s\n" "$f"' < "$TRUSTME_FIREBASE") || die "cannot stage the Firebase config on $BUILD_HOST"
  echo "$FIREBASE_REMOTE" | grep -q '^/.*trustme-train-firebase\.' || die "bad remote Firebase path"
fi

build_apple() {
  cd "$WT_APPLE/packages/app" || return 1
  rm -rf artifacts/trustme-train artifacts/mobile/package/ios-device-trustme
  RB_NO_EMULATOR=1 "$RB" --host "$BUILD_HOST" --pull artifacts/trustme-train/trustme-apple-mac.zip --pull artifacts/trustme-train/trustme-apple-ios.zip -- sh -c "
set -e
rm -rf artifacts/trustme-train artifacts/mobile/package/ios-device-trustme
sh scripts/package-macos.sh --trustme $FLAGS --no-sign artifacts/trustme-train/macos-out
sh scripts/package-mobile.sh ios-device --trustme $FLAGS --no-sign
mkdir -p artifacts/trustme-train
ditto -c -k --keepParent 'artifacts/trustme-train/macos-out/Trustme.app' artifacts/trustme-train/trustme-apple-mac.zip
ditto -c -k --keepParent 'artifacts/mobile/package/ios-device-trustme/Trustme.app' artifacts/trustme-train/trustme-apple-ios.zip
" || return 1
  cp -p artifacts/trustme-train/trustme-apple-mac.zip artifacts/trustme-train/trustme-apple-ios.zip "$TRAIN/unsigned/" || return 1
}
build_android() {
  local fbarg
  printf -v fbarg '%q' "$FIREBASE_REMOTE"
  cd "$WT_ANDROID/packages/app" || return 1
  rm -rf artifacts/trustme-train artifacts/mobile/package/android-trustme
  RB_NO_EMULATOR=1 "$RB" --host "$BUILD_HOST" --pull artifacts/trustme-train/trustme-unsigned.apk -- sh -c "
set -e
rm -rf artifacts/trustme-train artifacts/mobile/package/android-trustme
GOOGLE_SERVICES_FILE=$fbarg sh scripts/package-mobile.sh android --trustme $FLAGS --no-install
cp artifacts/mobile/package/android-trustme/*.apk artifacts/trustme-train/trustme-unsigned.apk
" || return 1
  cp -p artifacts/trustme-train/trustme-unsigned.apk "$TRAIN/unsigned/" || return 1
}
( phase build-apple build_apple ) & PA=$!
( phase build-android build_android ) & PD=$!
wait $PA; wait $PD
if [ "$(rc_of build-apple)" != 0 ] || [ "$(rc_of build-android)" != 0 ]; then
  [ "$(rc_of build-apple)" = 0 ] || { echo "FAIL build-apple; tail:"; tail -n 25 "$TRAIN/logs/build-apple.log"; }
  [ "$(rc_of build-android)" = 0 ] || { echo "FAIL build-android; tail:"; tail -n 25 "$TRAIN/logs/build-android.log"; }
  die "a build failed; nothing verified, nothing installed"
fi
echo "ok   built on $BUILD_HOST (apple $(secs_of build-apple) s, android $(secs_of build-android) s)"

# ---------------------------------------------------------------- sign on this Mac (the sign host)
echo "== sign on $SIGN_HOST $(date '+%T')"
U="$TRAIN/unsigned"; S="$TRAIN/signed"
do_sign() {
  local BT
  rm -rf "$S/mac" "$S/ios" "$S/android"; mkdir -p "$S/mac" "$S/ios" "$S/android" "$S/x" || return 1
  # Mac: unzip the unsigned app, sign inside-out with the Developer ID, re-zip.
  ditto -x -k "$U/trustme-apple-mac.zip" "$S/x/mac" && mv "$S/x/mac/Trustme.app" "$S/mac/Trustme.app" || return 1
  HOORSE_MAC_SIGN_IDENTITY="$TRUSTME_DEV_ID" sh "$WT_APPLE/packages/app/scripts/package-macos.sh" --sign-only "$S/mac/Trustme.app" || return 1
  (cd "$S/mac" && ditto -c -k --keepParent "Trustme.app" "$S/Trustme.app.zip") || return 1
  # iOS: unzip the unsigned app and sign it with the team's wildcard development profile; never installed here.
  ditto -x -k "$U/trustme-apple-ios.zip" "$S/x/ios" && mv "$S/x/ios/Trustme.app" "$S/x/ios/Trustme.app.unsigned" || return 1
  "$TOOLS/sign-trustme-ios.sh" "$S/x/ios/Trustme.app.unsigned" "$S/Trustme-$LABEL.ipa" "$S/ios/Trustme.app" "$TRUSTME_TEAM" "$TRUSTME_IOS_IDENTITY" "$TRUSTME_IOS_PROFILE" "${TRUSTME_IPAD_UDID:-}" || return 1
  # Android: align + sign with the release keystore.
  BT=${TRUSTME_BUILD_TOOLS:-$(ls -d "$HOME/Library/Android/sdk/build-tools"/*/ 2>/dev/null | sort -V | tail -n 1)}
  "$TOOLS/sign-trustme-android.sh" "$U/trustme-unsigned.apk" "$S/Trustme-$LABEL-android.apk" "$TRUSTME_KEYSTORE" "$TRUSTME_KEY_ALIAS" "$TRUSTME_KEY_PASS_FILE" "$BT" || return 1
}
phase sign do_sign || { tail -n 25 "$TRAIN/logs/sign.log"; die "signing failed; nothing installed"; }
cp -p "$S/Trustme.app.zip" "$S/Trustme-$LABEL.ipa" "$S/Trustme-$LABEL-android.apk" "$TRAIN/final/" || die "cannot assemble final/"
( cd "$TRAIN/final" && shasum -a 256 Trustme.app.zip "Trustme-$LABEL.ipa" "Trustme-$LABEL-android.apk" > SHA256SUMS ) || die "SHA256SUMS"

# ---------------------------------------------------------------- verify
echo "== verify $(date '+%T')"
phase verify env TRUSTME_VERSION="$VERSION" TRUSTME_BUILD="$BUILD" TRUSTME_TEAM="$TRUSTME_TEAM" TRUSTME_IPAD_UDID="${TRUSTME_IPAD_UDID:-}" TRUSTME_ANDROID_CERT="${TRUSTME_ANDROID_CERT:-}" TRUSTME_REPO="$WT_APPLE" TRUSTME_BUILD_TOOLS="${TRUSTME_BUILD_TOOLS:-}" zsh "$TOOLS/verify-trustme.sh" "$TRAIN/final" "$LABEL"
if [ "$(rc_of verify)" = 0 ] && grep -q '^== result: PASS' "$TRAIN/logs/verify.log"; then
  echo "ok   verify-trustme.sh: $(grep -c '^ok ' "$TRAIN/logs/verify.log") checks, PASS ($(secs_of verify) s)"
else grep -E '^FAIL' "$TRAIN/logs/verify.log" | head -n 20; die "verification failed; nothing installed (read $TRAIN/logs/verify.log)"; fi
ZIP_SHA=$(shasum -a 256 "$TRAIN/final/Trustme.app.zip" | awk '{print $1}')
IPA_SHA=$(shasum -a 256 "$TRAIN/final/Trustme-$LABEL.ipa" | awk '{print $1}')
APK_SHA=$(shasum -a 256 "$TRAIN/final/Trustme-$LABEL-android.apk" | awk '{print $1}')

# ---------------------------------------------------------------- installs
stage_to() { # <host> <local dir> <dir under ~/.local/state/trustme-train on the host>
  tar -C "$2" -cf - . | cap 240 ssh $SSHO "$1" 'D=$HOME/.local/state/trustme-train/'"$3"'; rm -rf "$D"; mkdir -p "$D" && chmod 700 "$D" && tar -C "$D" -xf -'
}
mac_install() { # <host> <probe 0|1>
  local h=$1 p=$2 M="$TRAIN/stage/mac"
  if [ "$h" = "$(hostname -s)" ]; then
    PROBE=$p TRUSTME_GUI_LOCK_HOST="${TRUSTME_MAC_GUI_LOCK_HOST:-}" TRUSTME_GUI_LOCK="${TRUSTME_MAC_GUI_LOCK:-}" bash "$M/trustme-mac-run.sh" "$M"
  else
    stage_to "$h" "$M" stage/mac || return 1
    cap 420 ssh $SSHO "$h" "PROBE=$p TRUSTME_GUI_LOCK_HOST='${TRUSTME_MAC_GUI_LOCK_HOST:-}' TRUSTME_GUI_LOCK='${TRUSTME_MAC_GUI_LOCK:-}' bash \$HOME/.local/state/trustme-train/stage/mac/trustme-mac-run.sh \$HOME/.local/state/trustme-train/stage/mac"
  fi
}
mac_stage() {
  mkdir -p "$TRAIN/stage/mac"; chmod 700 "$TRAIN/stage"
  cp -p "$TRAIN/final/Trustme.app.zip" "$TRAIN/stage/mac/" && cp "$TOOLS/trustme-mac.zsh" "$TOOLS/trustme-mac-run.sh" "$TRAIN/stage/mac/" \
    && printf 'ZIP_SHA=%s\nTRUSTME_VER=%s\nTRUSTME_BUILD=%s\nTEAM=%s\n' "$ZIP_SHA" "$VERSION" "$BUILD" "$TRUSTME_TEAM" > "$TRAIN/stage/mac/stage.env"
}
MAC_HOSTS=${TRUSTME_MAC_HOSTS:-}
ANDROID_SERIALS=${TRUSTME_ANDROID_SERIALS:-}
INSTALLS=""
for h in $MAC_HOSTS; do INSTALLS="$INSTALLS mac-$h"; done
for s in $ANDROID_SERIALS; do INSTALLS="$INSTALLS android-$s"; done
install_ok() { [ "$(rc_of "$1")" = 0 ] && grep -q '^== result: PASS' "$TRAIN/logs/$1.log" 2>/dev/null; }
deferred() { [ "$(rc_of "$1")" = 9 ] && grep -qiE 'held|in use' "$TRAIN/logs/$1.log" 2>/dev/null; }
if [ $DRY = 1 ]; then
  echo "== DRY RUN $(date '+%T'): read-only probe of the Mac installer on each Mac (nothing is quit, replaced or launched)"
  mac_stage || die "cannot stage the Mac install files"
  PIDS=""
  for h in $MAC_HOSTS; do ( phase "probe-mac-$h" mac_install "$h" 1 ) & PIDS="$PIDS $!"; done
  for p in $PIDS; do wait "$p"; done
  for h in $MAC_HOSTS; do
    install_ok "probe-mac-$h" && echo "ok   probe mac-$h: $(grep -h '^STATE\|^ok   probe' "$TRAIN/logs/probe-mac-$h.log" | tr '\n' ' ' | cut -c1-140)" \
      || { echo "FAIL probe mac-$h (rc $(rc_of "probe-mac-$h")); tail:"; tail -n 8 "$TRAIN/logs/probe-mac-$h.log"; }
  done
  echo "== nothing installed. A real run installs now (Android $ANDROID_SERIALS; the iPad is never installed by this train)"
else
  echo "== installs $(date '+%T'): $INSTALLS (iOS IPA is built and verified only; never installed by this train)"
  mac_stage || die "cannot stage the Mac install files"
  PIDS=""
  for h in $MAC_HOSTS; do ( phase "install-mac-$h" mac_install "$h" 0 ) & PIDS="$PIDS $!"; done
  for s in $ANDROID_SERIALS; do
    ( phase "install-android-$s" env TRUSTME_ADB_CONNECT="${TRUSTME_ANDROID_CONNECT:-}" "$TOOLS/trustme-android.zsh" "$s" "$TRAIN/final/Trustme-$LABEL-android.apk" "$BUILD" "$VERSION" "$APK_SHA" ) & PIDS="$PIDS $!"
  done
  for p in $PIDS; do wait "$p"; done
  for n in $INSTALLS; do
    if install_ok "install-$n"; then echo "ok   install $n ($(secs_of "install-$n") s)"
    elif deferred "install-$n"; then echo "defer install $n: device lock held; finish later with the same command (see receipt)"
    else echo "FAIL install $n (rc $(rc_of "install-$n")); tail:"; tail -n 8 "$TRAIN/logs/install-$n.log"; fi
  done
fi

# ---------------------------------------------------------------- receipt
TOTAL=$(( $(date +%s) - T0 ))
allok=1; DEFERRED=""; FAILED=""
if [ $DRY = 0 ]; then for n in $INSTALLS; do
  if install_ok "install-$n"; then :; elif deferred "install-$n"; then DEFERRED="$DEFERRED $n"; else allok=0; FAILED="$FAILED $n"; fi
done; fi
VERDICT=$([ $DRY = 1 ] && echo "DRY RUN" || { [ $allok = 0 ] && echo "FAIL (installs:$FAILED)" || { [ -n "$DEFERRED" ] && echo "PASS with deferred installs:$DEFERRED" || echo PASS; }; })
{
  echo "# Trustme $LABEL train: $VERDICT"
  echo "sha $SHA (on ${ONREF:-NO PUBLISHED BRANCH}); version $VERSION build $BUILD; $(date '+%F %T %z'); total ${TOTAL} s"
  echo
  echo "## Phase times (seconds)"
  cat "$TRAIN/receipts/time-"*.txt | sort -t= -k4 | sed 's/^/- /'
  echo
  echo "## SHA-256"
  cat "$TRAIN/final/SHA256SUMS"
  if [ $DRY = 0 ]; then echo; echo "## Installs"; for n in $INSTALLS; do echo "- $n: rc $(rc_of "install-$n"), $(secs_of "install-$n") s; $(grep -h '^STATE' "$TRAIN/logs/install-$n.log" 2>/dev/null | tr '\n' ' ' | cut -c1-240)"; done
    if [ -n "$DEFERRED" ]; then echo; echo "## Deferred"; for n in $DEFERRED; do echo "- $n: a device lock was held; re-run the installer for this device (package stays in $TRAIN/final)"; done; fi; fi
} > "$TRAIN/receipts/TRAIN.md"
echo "== summary"
echo "Trustme $LABEL ($VERSION / $BUILD) from $SHORT: $VERDICT in ${TOTAL} s. Package $TRAIN/final; receipt $TRAIN/receipts/TRAIN.md."
[ $DRY = 1 ] && exit 0
exit $allok
