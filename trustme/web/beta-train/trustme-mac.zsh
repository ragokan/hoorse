#!/bin/zsh
# Trustme beta train: replace /Applications/Trustme.app on one Mac with the staged Trustme build.
# Runs ON the Mac from a stage directory holding Trustme.app.zip, this script and stage.env
# (ZIP_SHA, TRUSTME_VER, TRUSTME_BUILD, TEAM). Touches no Hoorse or Hoorse Beta app, data or daemon.
#
# The same bundle id (com.ragokan.trustme.nsh) and data folder are kept, so this is an in-place update:
# - the old data folder is copied to the backup directory BEFORE the app is replaced (never deleted);
# - the previous app is moved to the backup directory (last 3 kept);
# - a running Trustme is quit gracefully (never killed) and relaunched in the background; a quit Trustme
#   stays quit;
# - an installed build newer than the package refuses (never downgrades); the same build is a no-op;
# - PROBE=1 runs every check and exits before quitting or replacing anything.
# usage: trustme-mac.zsh <stage dir>
set -u -o pipefail
STAGE=${1:?stage dir}
source "$STAGE/stage.env" || exit 2
ID=com.ragokan.trustme.nsh; NAME="Trustme"; SCHEME=trustme
APP=${TRUSTME_APP:-"/Applications/$NAME.app"}
BACKUP=${TRUSTME_BACKUP:-$HOME/.local/state/trustme-train/backup}
DATA=${TRUSTME_DATA:-"$HOME/Library/Application Support/$NAME"}
bad=0
ok() { print -r -- "ok   $*"; }
fail() { print -r -- "FAIL $*"; bad=1; }
info() { print -r -- "info $*"; }
die() { fail "$*"; print -r -- "== result: FAIL"; exit 1; }
asn_of() { lsappinfo find bundleid=$ID 2>/dev/null; }
pid_now() { local a; a=$(asn_of); [ -n "$a" ] && lsappinfo info -only pid "$a" 2>/dev/null | sed -n 's/.*= *\([0-9][0-9]*\).*/\1/p'; }
plist_get() { plutil -extract "$2" raw -o - "$1" 2>/dev/null; }
data_state() { print -r -- "$(stat -f '%m %z' "$DATA" 2>/dev/null || echo none) | entries=$(ls -A "$DATA" 2>/dev/null | wc -l | tr -d ' ')"; }

print -r -- "== $(hostname -s) $(id -un) $(date '+%F %T %z') Trustme $TRUSTME_VER build $TRUSTME_BUILD"
got=$(shasum -a 256 "$STAGE/Trustme.app.zip" | awk '{print $1}')
[ "$got" = "$ZIP_SHA" ] && ok "sha256 Trustme.app.zip $got" || die "sha256 $got, want $ZIP_SHA"

T=$(mktemp -d "${TMPDIR:-/tmp}/trustme-train.XXXXXX") || exit 1
trap 'rm -rf "$T"' EXIT
ditto -x -k "$STAGE/Trustme.app.zip" "$T" || die "unzip"
N="$T/$NAME.app"; [ -d "$N" ] || die "the zip has no $NAME.app"
P="$N/Contents/Info.plist"
[ "$(plist_get "$P" CFBundleIdentifier)" = "$ID" ] && [ "$(plist_get "$P" CFBundleName)" = "$NAME" ] && [ "$(plist_get "$P" CFBundleURLTypes.0.CFBundleURLSchemes.0)" = "$SCHEME" ] && ok "bundle $ID, name $NAME, scheme $SCHEME" || die "bundle identity in the zip"
[ "$(plist_get "$P" CFBundleShortVersionString)" = "$TRUSTME_VER" ] && [ "$(plist_get "$P" CFBundleVersion)" = "$TRUSTME_BUILD" ] && ok "zip is $TRUSTME_VER / $TRUSTME_BUILD" || die "zip version $(plist_get "$P" CFBundleShortVersionString) / $(plist_get "$P" CFBundleVersion)"
[ ! -e "$N/Contents/MacOS/hoorse-beta" ] && ok "no bundled hoorse-beta helper" || fail "Trustme.app carries a hoorse-beta helper"
codesign --verify --deep --strict "$N" >/dev/null 2>&1 && ok "strict codesign verify (the new app, deep)" || die "strict codesign verify"
dv=$(codesign -dvvv "$N" 2>&1)
print -r -- "$dv" | grep -Eq '^Authority=Developer ID Application: ' && ok "codesign: Developer ID Application authority" || fail "codesign lacks a Developer ID Application authority"
print -r -- "$dv" | grep -Eq "^TeamIdentifier=$TEAM$" && ok "codesign: team $TEAM" || fail "codesign lacks team $TEAM"
print -r -- "$dv" | grep -Eq '^Timestamp=' && ok "codesign: secure timestamp" || fail "codesign lacks a timestamp"
print -r -- "$dv" | grep -Eq 'flags=0x10000\(runtime\)' && ok "codesign: hardened runtime" || fail "codesign lacks the hardened runtime"
[ "$bad" = 0 ] || die "the new app is not what it should be; nothing was changed"

# ---- what is installed now
cur=""
[ -e "$APP" ] && cur=$(plist_get "$APP/Contents/Info.plist" CFBundleVersion)
if [ -n "$cur" ]; then
  info "installed now: $(plist_get "$APP/Contents/Info.plist" CFBundleShortVersionString) / $cur"
  if [ "$cur" -gt "$TRUSTME_BUILD" ] 2>/dev/null; then die "installed build $cur is newer than $TRUSTME_BUILD; not downgrading"; fi
  if [ "$cur" = "$TRUSTME_BUILD" ]; then
    ok "already at build $TRUSTME_BUILD; nothing to do"
    print -r -- "STATE was_running=$([ -n "$(asn_of)" ] && echo yes || echo no) relaunched=no replaced=no build=$TRUSTME_BUILD"
    print -r -- "== result: PASS"
    exit 0
  fi
else
  info "$NAME.app is not installed here (first install)"
fi
pid0=$(pid_now); was=no; [ -n "$pid0" ] && was=yes
data0=$(data_state)
info "was running: $was (pid ${pid0:-none}); data folder before: $data0"
if [ "${PROBE:-0}" = 1 ]; then
  ok "probe: would $([ "$was" = yes ] && echo "quit it gracefully, archive the data folder, replace $cur -> $TRUSTME_BUILD and relaunch it in the background" || echo "archive the data folder, replace $cur -> $TRUSTME_BUILD and leave it quit")"
  print -r -- "STATE was_running=$was probe=yes"
  print -r -- "== result: PASS"
  exit 0
fi

# ---- quit gracefully (never killed)
if [ "$was" = yes ]; then
  osascript -l JavaScript -e 'ObjC.import("AppKit")' -e "$.NSRunningApplication.runningApplicationWithProcessIdentifier($pid0).terminate" >/dev/null 2>&1
  for i in {1..40}; do [ -z "$(asn_of)" ] && break; sleep 1; done
  [ -z "$(asn_of)" ] && ok "$NAME quit gracefully (was pid $pid0)" || die "$NAME still running after a graceful quit (pid $pid0); not killed, nothing replaced"
fi

# ---- archive the data folder before the app changes; then replace the app
mkdir -p "$BACKUP" || die "cannot make $BACKUP"
if [ -d "$DATA" ]; then
  archive="$BACKUP/Application Support $NAME.$(date +%Y%m%d-%H%M%S)"
  ditto "$DATA" "$archive" || die "could not archive $DATA; nothing replaced"
  [ "$(ls -A "$DATA" 2>/dev/null | wc -l | tr -d ' ')" = "$(ls -A "$archive" 2>/dev/null | wc -l | tr -d ' ')" ] && ok "archived data folder to $archive (original kept)" || fail "archived copy differs from $DATA; nothing replaced"
else
  info "no existing data folder at $DATA to archive"
fi
[ "$bad" = 0 ] || die "the data archive was not made; nothing replaced"
if [ -e "$APP" ]; then
  mv "$APP" "$BACKUP/$NAME.app.${cur:-0}.$(date +%s)" || die "could not move the previous $NAME.app aside; nothing replaced"
  info "previous app moved to $BACKUP"
fi
ditto "$N" "$APP" || die "install $APP failed (the previous app is in $BACKUP)"
ok "$NAME.app installed"
[ "$(plist_get "$APP/Contents/Info.plist" CFBundleIdentifier)" = "$ID" ] && [ "$(plist_get "$APP/Contents/Info.plist" CFBundleVersion)" = "$TRUSTME_BUILD" ] && [ "$(plist_get "$APP/Contents/Info.plist" CFBundleShortVersionString)" = "$TRUSTME_VER" ] && ok "read back $ID $TRUSTME_VER / $TRUSTME_BUILD" || fail "read back wrong: $(plist_get "$APP/Contents/Info.plist" CFBundleShortVersionString) / $(plist_get "$APP/Contents/Info.plist" CFBundleVersion)"
codesign --verify --deep --strict "$APP" >/dev/null 2>&1 && ok "strict codesign verify (installed)" || fail "strict codesign verify (installed)"

# ---- relaunch only if it was open; a quit app stays quit
relaunched=no
if [ "$was" = yes ]; then
  t0=$(date +%s)
  open -g -b "$ID" && for i in {1..30}; do [ -n "$(pid_now)" ] && break; sleep 1; done
  p1=$(pid_now)
  if [ -n "$p1" ]; then
    ok "relaunched in the background (pid $p1)"; relaunched=yes; sleep 12
    [ "$(pid_now)" = "$p1" ] && ok "still running 12 s later" || fail "$NAME is not running 12 s after the relaunch"
    crash=$(find "$HOME/Library/Logs/DiagnosticReports" -maxdepth 1 -iname '*trustme*' -newermt "$(date -r $t0 '+%Y-%m-%d %H:%M:%S')" 2>/dev/null | head -n 3)
    [ -z "$crash" ] && ok "no new crash reports" || fail "new crash reports: $crash"
  else
    fail "$NAME did not relaunch"
  fi
else
  ok "left quit, as it was"
fi
data1=$(data_state)
if [ "$was" = no ]; then
  [ "$data1" = "$data0" ] && ok "user data untouched ($data1)" || fail "user data changed: $data0 -> $data1"
else
  info "user data after the relaunch: $data1 (the app writes it while it runs)"
fi
ls -dt "$BACKUP"/"$NAME".app.* 2>/dev/null | tail -n +4 | while read -r old; do rm -rf "$old"; done
print -r -- "STATE was_running=$was relaunched=$relaunched replaced=yes build=$TRUSTME_BUILD"
print -r -- "== result: $([ "$bad" = 0 ] && print -r -- PASS || print -r -- FAIL)"
exit "$bad"
