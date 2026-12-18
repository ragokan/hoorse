#!/bin/sh
# Sandbox tests for the Trustme train helpers (trustme/web/beta-train): the Android install-over guard
# (stubbed adb/apksigner; no device and no real adb is touched) and the train's --guards-only refusal
# output with a config that names nothing real. Run from anywhere: sh trustme/web/beta-train/sandbox.test.sh
set -u
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../.." && pwd)
fail=0
ok() { echo "ok: $1"; }
bad() { echo "FAIL: $1"; fail=1; }
expect_contains() { case "$2" in *"$3"*) ok "$1" ;; *) bad "$1 (missing: $3)"; echo "  output: $(echo "$2" | head -4)" ;; esac; }
expect_not_contains() { case "$2" in *"$3"*) bad "$1 (unexpected: $3)"; echo "  output: $(echo "$2" | head -4)" ;; *) ok "$1" ;; esac; }

sandbox=$(mktemp -d "${TMPDIR:-/tmp}/trustme-train-test.XXXXXX") || exit 1
trap 'rm -rf "$sandbox"' EXIT INT TERM
bin="$sandbox/bin"; mkdir -p "$bin" "$sandbox/sdk/platform-tools" "$sandbox/sdk/build-tools/36.0.0" "$sandbox/home"
apk="$sandbox/Test-build.apk"; printf 'trustme apk payload' > "$apk"
sha=$(shasum -a 256 "$apk" | awk '{print $1}')

cat > "$bin/adb" <<'STUB'
#!/bin/sh
echo "ADB: $*" >&2
if [ "${FAKE_ADB_ALLOWED:-}" != 1 ]; then echo "FORBIDDEN: adb $*" >&2; exit 99; fi
case "$*" in
  *"get-state"*) echo device; exit 0 ;;
  *" shell pm path "*)
    [ "${FAKE_ADB_INSTALLED:-1}" = 1 ] && echo "package:/data/app/test/base.apk"
    exit 0 ;;
  *" pull "*)
    dest=
    for a in "$@"; do dest=$a; done
    printf 'installed-cert' > "$dest"
    exit 0 ;;
  *" shell dumpsys package "*)
    if [ -n "${FAKE_ADB_STATE:-}" ] && [ -f "$FAKE_ADB_STATE/installed-after" ]; then
      set -- $(cat "$FAKE_ADB_STATE/installed-after")
      echo "    versionCode=$1 minSdk=26 targetSdk=37"
      echo "    versionName=$2"
    elif [ "${FAKE_ADB_INSTALLED:-1}" = 1 ]; then
      echo "    versionCode=${FAKE_ADB_VERSION:-1} minSdk=26 targetSdk=37"
      echo "    versionName=${FAKE_ADB_VERSION_NAME:-0.1.0}"
    else
      exit 0
    fi
    echo "    firstInstallTime=2026-12-01 10:00:00"
    exit 0 ;;
  *" install -r "*) [ -n "${FAKE_ADB_STATE:-}" ] && printf '%s %s\n' "${FAKE_ADB_INSTALL_CODE:-101000007}" "${FAKE_ADB_INSTALL_NAME:-0.1.0}" > "$FAKE_ADB_STATE/installed-after"; echo "Success"; exit 0 ;;
esac
exit 0
STUB
cat > "$bin/apksigner" <<'STUB'
#!/bin/sh
last=
for a in "$@"; do last=$a; done
# build-tools 36 prints "Signer #1 certificate SHA-256 digest: …"; 37 prints "V3.0 Signer: certificate SHA-256 digest: …".
signer="Signer #1"; [ "${FAKE_APKSIGNER:-36}" = 37 ] && signer="V3.0 Signer:"
case "$last" in
  *installed.apk) echo "$signer certificate SHA-256 digest: ${FAKE_INSTALLED_CERT:-newcert}" ;;
  *) echo "$signer certificate SHA-256 digest: newcert" ;;
esac
STUB
chmod +x "$bin/adb" "$bin/apksigner"
cp "$bin/adb" "$sandbox/sdk/platform-tools/adb"
cp "$bin/apksigner" "$sandbox/sdk/build-tools/36.0.0/apksigner"
chmod +x "$sandbox/sdk/platform-tools/adb" "$sandbox/sdk/build-tools/36.0.0/apksigner"

n=0
run_android() { # extra env words...
  n=$((n + 1)); mkdir -p "$sandbox/state-$n"
  out=$(env PATH="/usr/bin:/bin:/usr/sbin:/sbin" HOME="$sandbox/home" TMPDIR="$sandbox" \
    ANDROID_HOME="$sandbox/sdk" TRUSTME_BUILD_TOOLS="$sandbox/sdk/build-tools/36.0.0" \
    TRUSTME_ANDROID_LOCK="$sandbox/android-$n.lock" FAKE_ADB_STATE="$sandbox/state-$n" "$@" \
    zsh "$here/trustme-android.zsh" emulator-5554 "$apk" 101000007 0.1.0 "$sha" 2>&1)
  rc=$?
}
# 1. installed build matches the cert: install -r, never uninstall
run_android FAKE_ADB_ALLOWED=1
[ "$rc" = 0 ] && ok "android: matching cert installs" || bad "android: matching cert install (rc=$rc)"
expect_contains "android: runs install -r" "$out" "ADB: -s emulator-5554 install -r $apk"
expect_not_contains "android: never uninstalls" "$out" "ADB: -s emulator-5554 uninstall"
expect_contains "android: read back the version" "$out" "read back 101000007 / 0.1.0"
# 2. mismatched cert: refuses, no install, no uninstall
run_android FAKE_ADB_ALLOWED=1 FAKE_INSTALLED_CERT=oldcert
[ "$rc" != 0 ] && ok "android: mismatched cert refuses" || bad "android: mismatched cert must fail"
expect_contains "android: mismatch names the certificate" "$out" "signing certificate"
expect_contains "android: mismatch leaves the old app untouched" "$out" "never uninstalls an app"
expect_not_contains "android: mismatch never installs" "$out" "ADB: -s emulator-5554 install"
expect_not_contains "android: mismatch never uninstalls" "$out" "ADB: -s emulator-5554 uninstall"
# 2b. apksigner 37's digest lines: a matching cert installs, a mismatched one refuses
run_android FAKE_ADB_ALLOWED=1 FAKE_APKSIGNER=37
[ "$rc" = 0 ] && ok "android: apksigner 37, matching cert installs" || { bad "android: apksigner 37 matching cert (rc=$rc)"; echo "$out" | tail -4; }
expect_contains "android: apksigner 37 reads the certificate" "$out" "installed signing certificate matches the APK (newcert)"
run_android FAKE_ADB_ALLOWED=1 FAKE_APKSIGNER=37 FAKE_INSTALLED_CERT=oldcert
[ "$rc" != 0 ] && ok "android: apksigner 37, mismatched cert refuses" || bad "android: apksigner 37 mismatch must fail"
expect_contains "android: apksigner 37 mismatch names both certificates" "$out" "(oldcert) differs from the APK's (newcert)"
expect_not_contains "android: apksigner 37 mismatch never installs" "$out" "ADB: -s emulator-5554 install"
# 3. fresh install (nothing installed): installs with no pull
run_android FAKE_ADB_ALLOWED=1 FAKE_ADB_INSTALLED=0
[ "$rc" = 0 ] && ok "android: fresh install succeeds" || { bad "android: fresh install (rc=$rc)"; echo "$out" | tail -6; }
expect_contains "android: fresh install runs install -r" "$out" "ADB: -s emulator-5554 install -r"
# 4. same build already installed: no-op, no install
run_android FAKE_ADB_ALLOWED=1 FAKE_ADB_VERSION=101000007
[ "$rc" = 0 ] && ok "android: same build is a no-op" || bad "android: same build (rc=$rc)"
expect_contains "android: same build reports nothing to do" "$out" "nothing to do"
expect_not_contains "android: same build does not install" "$out" "ADB: -s emulator-5554 install"
# 5. newer installed build: refuses before any install (never downgrades)
run_android FAKE_ADB_ALLOWED=1 FAKE_ADB_VERSION=101000099
[ "$rc" != 0 ] && ok "android: newer installed build refuses" || bad "android: downgrade must fail"
expect_not_contains "android: downgrade never installs" "$out" "ADB: -s emulator-5554 install"
# 6. wrong sha: refuses before touching adb at all
out=$(env PATH="/usr/bin:/bin:/usr/sbin:/sbin" HOME="$sandbox/home" TMPDIR="$sandbox" \
  ANDROID_HOME="$sandbox/sdk" TRUSTME_ANDROID_LOCK="$sandbox/android2.lock" FAKE_ADB_ALLOWED=0 \
  zsh "$here/trustme-android.zsh" emulator-5554 "$apk" 101000007 0.1.0 deadbeef 2>&1); rc=$?
[ "$rc" != 0 ] && ok "android: wrong sha refuses" || bad "android: wrong sha must fail"
expect_not_contains "android: wrong sha does not touch adb" "$out" "ADB:"
expect_not_contains "android: wrong sha never installs" "$out" "FORBIDDEN"

# 7. train --guards-only with no build host/identities configured: refuses cleanly, never builds or installs
node_dir=$(dirname "$(command -v node)")
# A throwaway clone for the train's source guard: its origin/beta/0.1.1 points at HEAD; the real checkout's refs are untouched.
git clone -q --shared --no-checkout "$root" "$sandbox/repo" 2>/dev/null || true
git -C "$sandbox/repo" update-ref refs/remotes/origin/beta/0.1.1 "$(git -C "$root" rev-parse HEAD)" 2>/dev/null || true
out=$(env PATH="$node_dir:/usr/bin:/bin:/usr/sbin:/sbin" HOME="$sandbox/home" TMPDIR="$sandbox" \
  TRUSTME_REPO="$sandbox/repo" TRUSTME_STATE="$sandbox/state" TRUSTME_TRAIN_ENV="$sandbox/none.env" \
  TRUSTME_BUILD_HOST="" RB=/nonexistent/rb.sh bash "$here/trustme-train.sh" --guards-only HEAD 2>&1); rc=$?
[ "$rc" = 0 ] && ok "train: --guards-only exits 0" || { bad "train: --guards-only exit (rc=$rc)"; echo "$out" | tail -8; }
expect_contains "train: refuses without a build host" "$out" "preflight: build host reachable"
expect_not_contains "train: guards-only never builds" "$out" "== build unsigned"
# 8. the version and build come from the commit's channel.mjs, for the stable train and for a beta number
channel() { node "$root/packages/app/scripts/channel.mjs" trustme --get "$@"; }
expect_contains "train: stable version and build from channel.mjs" "$out" "version $(channel version) build $(channel build)"
out=$(env PATH="$node_dir:/usr/bin:/bin:/usr/sbin:/sbin" HOME="$sandbox/home" TMPDIR="$sandbox" \
  TRUSTME_REPO="$sandbox/repo" TRUSTME_STATE="$sandbox/state" TRUSTME_TRAIN_ENV="$sandbox/none.env" \
  TRUSTME_BUILD_HOST="" RB=/nonexistent/rb.sh bash "$here/trustme-train.sh" --guards-only HEAD 7 2>&1)
expect_contains "train: beta 7 version and build from channel.mjs" "$out" "version $(channel version --beta-build 7) build $(channel build --beta-build 7)"

if [ "$fail" = 0 ]; then echo "trustme-train sandbox: PASS"; else echo "trustme-train sandbox: FAIL"; fi
exit "$fail"
