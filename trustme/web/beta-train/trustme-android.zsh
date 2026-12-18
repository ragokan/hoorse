#!/bin/zsh
# Trustme Android install-over: adb install -r of the Trustme APK only, never uninstalling anything.
# Runs on the Mac that holds adb and talks to the phone (or an emulator).
# usage: trustme-android.zsh <adb-serial-or-endpoint> <apk> <versionCode> <versionName> <sha256>
#
# Guards, in order, before any install:
#   1. the APK's sha256 matches;
#   2. the installed versionCode is not newer than the package (never downgrade) and the same build is a no-op;
#   3. when com.ragokan.trustme.nsh is installed, its APK is pulled (read-only) and its signing certificate
#      (apksigner --print-certs) must equal the new APK's. A mismatch or unreadable certificate refuses, exits 1,
#      and leaves the old app untouched: never uninstall; ask the manager how to replace a differently signed app.
# After install: the versionCode/versionName read back and firstInstallTime must be unchanged (an update keeps data).
set -u -o pipefail
SERIAL=${1:?adb serial}; APK=${2:?apk}; CODE=${3:?versionCode}; VER=${4:?versionName}; SHA=${5:?sha256}
ID=com.ragokan.trustme.nsh
SDK=${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}}
ADB=${TRUSTME_ADB:-$SDK/platform-tools/adb}
BT=${TRUSTME_BUILD_TOOLS:-$(ls -d "$SDK"/build-tools/*/ 2>/dev/null | sort -V | tail -n 1)}
BT=${BT%/}
APKSIGNER=${TRUSTME_APKSIGNER:-$BT/apksigner}
SAFE_SERIAL=$(print -r -- "$SERIAL" | tr -c 'A-Za-z0-9._-' '_')
LOCK=${TRUSTME_ANDROID_LOCK:-$HOME/.local/state/trustme-android-$SAFE_SERIAL.lock}
HOLDER="Trustme Android install ($SERIAL) since $(date '+%F %T') pid $$"
bad=0
ok() { print -r -- "ok   $*"; }
fail() { print -r -- "FAIL $*"; bad=1; }
info() { print -r -- "info $*"; }
die() { fail "$*"; print -r -- "== result: FAIL"; exit 1; }
result() { print -r -- "== result: $([ "$bad" = 0 ] && print -r -- PASS || print -r -- FAIL)"; exit "$bad"; }

[ -x "$ADB" ] || die "no adb at $ADB (set ANDROID_HOME or TRUSTME_ADB)"
[ -x "$APKSIGNER" ] || die "no apksigner at $APKSIGNER (set TRUSTME_APKSIGNER or build an Android SDK build-tools)"
[ -f "$APK" ] || die "no APK at $APK"
mkdir -p "${LOCK:h}" || die "cannot make ${LOCK:h}"
mkdir "$LOCK" 2>/dev/null || { print -r -- "FAIL $LOCK is held: $(cat "$LOCK/holder" 2>/dev/null)"; print -r -- "== result: FAIL"; exit 9; }
print -r -- "$HOLDER" > "$LOCK/holder"
T=$(mktemp -d "${TMPDIR:-/tmp}/trustme-android.XXXXXX") || exit 1
trap '[ "$(cat "$LOCK/holder" 2>/dev/null)" = "$HOLDER" ] && rm -rf "$LOCK"; rm -rf "$T"' EXIT INT TERM

A() { "$ADB" -s "$SERIAL" "$@"; }
if [ "$(A get-state 2>/dev/null | tr -d '\r')" != device ]; then
  if [ -n "${TRUSTME_ADB_CONNECT:-}" ]; then
    "$ADB" connect "$TRUSTME_ADB_CONNECT" >/dev/null 2>&1 || true
  else
    die "$SERIAL is not connected (set TRUSTME_ADB_CONNECT to the phone's adb endpoint to connect first)"
  fi
fi
got=$(shasum -a 256 "$APK" | awk '{print $1}')
[ "$got" = "$SHA" ] && ok "sha256 $got" || die "sha256 $got, want $SHA"
A get-state >/dev/null 2>&1 || die "$SERIAL is not connected"
print -r -- "== $(hostname -s) $(date '+%F %T %z'); Trustme $VER build $CODE on $SERIAL"

pk() { A shell dumpsys package "$ID" 2>/dev/null | tr -d '\r'; }
codeof() { pk | grep -m1 -o 'versionCode=[0-9]*' | cut -d= -f2; }
nameof() { pk | grep -m1 -o 'versionName=[^ ]*' | cut -d= -f2; }
first_of() { pk | grep -m1 -o 'firstInstallTime=.*' | cut -d= -f2; }
# The signers' SHA-256 digests, one each: build-tools 36 prints "Signer #1 certificate SHA-256 digest: …", 37 prints
# "V3.0 Signer: certificate SHA-256 digest: …".
cert_digests() { "$APKSIGNER" verify --print-certs "$1" 2>/dev/null | sed -n -E 's/^(V[0-9.]+ )?Signer( #[0-9]+)?:? certificate SHA-256 digest: //p' | tr 'A-F' 'a-f' | sort -u | tr '\n' ' ' | sed 's/ *$//'; }

prior=$(codeof); first0=$(first_of)
if [ -n "$prior" ]; then
  info "installed now: versionCode $prior, firstInstallTime ${first0:-none}"
  if [ "$prior" -gt "$CODE" ] 2>/dev/null; then die "installed versionCode $prior is newer than $CODE; not downgrading"; fi
  if [ "$prior" = "$CODE" ] && [ "$(nameof)" = "$VER" ]; then
    ok "already at build $CODE / $VER; nothing to do"
    print -r -- "STATE replaced=no build=$CODE"
    print -r -- "== result: PASS"
    exit 0
  fi
  installed_path=$(A shell pm path "$ID" 2>/dev/null | tr -d '\r' | sed -n 's/^package://p' | head -n 1)
  [ -n "$installed_path" ] || die "could not find the installed $ID APK to compare its signing certificate; refusing to install"
  A pull "$installed_path" "$T/installed.apk" >/dev/null 2>&1 || die "could not read the installed $ID APK to compare its signing certificate; refusing to install"
  installed_cert=$(cert_digests "$T/installed.apk")
  new_cert=$(cert_digests "$APK")
  if [ -z "$installed_cert" ] || [ -z "$new_cert" ]; then die "could not read the signing certificate of the installed $ID or the new APK; refusing to install"; fi
  if [ "$installed_cert" != "$new_cert" ]; then
    print -r -- "FAIL refusing to install $ID over the existing app: its signing certificate ($installed_cert) differs from the APK's ($new_cert)." >&2
    print -r -- "  The old app was left untouched; this script never uninstalls an app. Ask the manager how to replace it." >&2
    print -r -- "== result: FAIL"
    exit 1
  fi
  ok "installed signing certificate matches the APK ($new_cert)"
else
  info "$ID is not installed on $SERIAL (fresh install)"
fi

out=$(A install -r "$APK" 2>&1); print -r -- "$out"
print -r -- "$out" | grep -q '^Success' && ok "install -r Success" || die "install -r did not succeed (never uninstalled: a signer change needs the manager)"
[ "$(codeof)" = "$CODE" ] && [ "$(nameof)" = "$VER" ] && ok "read back $CODE / $VER" || fail "read back wrong: $(codeof) / $(nameof)"
first1=$(first_of)
if [ -n "$first0" ]; then
  [ "$first1" = "$first0" ] && ok "firstInstallTime unchanged ($first1): an update, the app's data stays" || fail "firstInstallTime changed: $first0 -> $first1"
fi
print -r -- "STATE replaced=yes build=$CODE prior=${prior:-none}"
result
