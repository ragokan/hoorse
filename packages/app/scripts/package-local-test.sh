#!/bin/sh
# Shell test for the --local opt-in in scripts/package-macos.sh and the iOS targets of
# scripts/package-mobile.sh. Stubs nsh, bun, security, codesign, plutil, xcrun and adb on PATH; nothing real runs.
#
#   scripts/package-local-test.sh
#
# Asserts: --local exports CARGO_PROFILE_RUNNER_LTO / _CODEGEN_UNITS / CARGO_INCREMENTAL to the
# `nsh package` it runs on the macOS and iOS targets (never on Android, where --local is ignored
# with a note); without --local it exports none of them; macos --local defaults to macos-local
# (never the installed/benchmarked macos-next); ios-device --local --install is refused (exit 2)
# before anything builds; bad arguments exit 2; mobile builds can read the source checkout's client; the physical-phone
# guards exit before any device is touched.
set -u
root=$(cd "$(dirname "$0")/.." && pwd)
fail=0

ok() { echo "ok: $1"; }
bad() { echo "FAIL: $1"; fail=1; }
expect_contains() { # expect_contains <label> <haystack> <needle>
  case "$2" in
    *"$3"*) ok "$1" ;;
    *) bad "$1 (missing: $3)"; echo "  output: $(echo "$2" | head -3)" ;;
  esac
}
expect_not_contains() { # expect_not_contains <label> <haystack> <needle>
  case "$2" in
    *"$3"*) bad "$1 (unexpected: $3)"; echo "  output: $(echo "$2" | head -3)" ;;
    *) ok "$1" ;;
  esac
}
expect_rc() { # expect_rc <label> <want: zero|two> <rc> <output>
  if [ "$2" = zero ]; then
    [ "$3" = 0 ] && ok "$1" || { bad "$1 (rc=$3, want 0)"; echo "  output: $(echo "$4" | head -3)"; }
  else
    [ "$3" = 2 ] && ok "$1" || { bad "$1 (rc=$3, want 2)"; echo "  output: $(echo "$4" | head -3)"; }
  fi
}

sandbox=$(mktemp -d "${TMPDIR:-/tmp}/hoorse-package-local-test.XXXXXX") || exit 1
trap 'rm -rf "$sandbox"' EXIT INT TERM
tree="$sandbox/tree"
bin="$sandbox/bin"
mkdir -p "$tree/scripts" "$sandbox/client/src" "$bin" "$sandbox/home"
cp "$root/scripts/package-macos.sh" "$root/scripts/package-mobile.sh" "$root/scripts/device-test.sh" "$root/scripts/mirror.sh" "$root/scripts/check-package-fakes.mjs" "$tree/scripts/"
printf 'export const fromSharedClient = true;\n' > "$sandbox/client/src/daemon-client.ts"

cat > "$bin/nsh" <<'STUB'
#!/bin/sh
case " $* " in
  *" --target ios "*|*" --target ios-simulator "*|*" --target android "*)
    grep -q 'fromSharedClient' ../client/src/daemon-client.ts ||
      { echo "Missing shared client beside the mobile app mirror" >&2; exit 1; } ;;
esac
echo "NSH_ARGS: $*"
echo "NSH_ENV LTO=${CARGO_PROFILE_RUNNER_LTO-} CGU=${CARGO_PROFILE_RUNNER_CODEGEN_UNITS-} INC=${CARGO_INCREMENTAL-}"
# Leave a fake package for the scripts' post-package check (check-package-fakes.mjs): a bundle whose
# executable is the name the stubbed plutil reports, and for Android an APK holding libnsh.so.
out= target= prev=
for a in "$@"; do
  case "$prev" in
    --out) out=$a ;;
    --target) target=$a ;;
  esac
  prev=$a
done
case "$target" in
  macos)
    mkdir -p "$out/Fake.app/Contents/MacOS"
    printf 'stub' > "$out/Fake.app/Contents/MacOS/com.example.testapp"
    printf '<plist/>\n' > "$out/Fake.app/Contents/Info.plist" ;;
  ios|ios-simulator)
    mkdir -p "$out/Fake.app"
    printf 'stub' > "$out/Fake.app/com.example.testapp"
    printf '<plist/>\n' > "$out/Fake.app/Info.plist" ;;
  android)
    mkdir -p "$out"
    python3 -c "import zipfile,sys; z=zipfile.ZipFile(sys.argv[1],'w'); z.writestr('lib/arm64-v8a/libnsh.so','stub'); z.close()" "$out/fake.apk" ;;
esac
STUB
cat > "$bin/security" <<'STUB'
#!/bin/sh
echo '  1) TESTIDENTITY123 "Apple Development: Test"'
STUB
cat > "$bin/bun" <<'STUB'
#!/bin/sh
echo "TESTIDENTITY123"
STUB
cat > "$bin/codesign" <<'STUB'
#!/bin/sh
case "$1" in
  -d) echo 'designated => identifier "test"' ;;
esac
exit 0
STUB
cat > "$bin/plutil" <<'STUB'
#!/bin/sh
case "$*" in
  *application-identifier*) echo "TESTTEAM01.com.example.testapp" ;;
  *) echo "com.example.testapp" ;;
esac
STUB
chmod +x "$bin/nsh" "$bin/bun" "$bin/security" "$bin/codesign" "$bin/plutil"
for t in xcrun adb; do
  printf '#!/bin/sh\necho "FORBIDDEN: %s $*" >&2\nexit 99\n' "$t" > "$bin/$t"
  chmod +x "$bin/$t"
done

# run_case <script-args...>: runs the script in the sandbox tree with the stubs first on PATH, the
# overrides unset in the environment, and TMPDIR inside the sandbox (so the package locks and temp
# dirs never touch the real ones). HOORSE_NSH_ALLOW_NO_PUSH=1 satisfies the merged push preflight.
# Output in $out, exit code in $rc.
# extra_env: NAME=value words for the next run only (the phone guards); empty otherwise.
extra_env=
run_case() {
  out=$(cd "$tree" && env -u CARGO_PROFILE_RUNNER_LTO -u CARGO_PROFILE_RUNNER_CODEGEN_UNITS -u CARGO_INCREMENTAL \
    -u HOORSE_PHONE_ADB -u HOORSE_PHONE_WINDOW_END \
    PATH="$bin:$PATH" TMPDIR="$sandbox" HOME="$sandbox/home" HOORSE_NSH_MIRRORS="$sandbox/mirrors" HOORSE_NSH_ALLOW_NO_PUSH=1 \
    HOORSE_MAC_SIGN_IDENTITY=TESTIDENTITY123 HOORSE_IPAD_UDID=TESTIPAD HOORSE_APPLE_TEAM=TESTTEAM01 \
    IOS_PROFILE=/nonexistent/profile IOS_SIGN_IDENTITY=TESTIDENTITY123 $extra_env \
    sh "$@" 2>&1)
  rc=$?
}

# --- package-macos.sh --------------------------------------------------------------------------------------
run_case scripts/package-macos.sh --local
expect_rc "macos --local succeeds" zero "$rc" "$out"
expect_contains "macos --local exports LTO=off" "$out" "LTO=off"
expect_contains "macos --local exports CODEGEN_UNITS=16" "$out" "CGU=16"
expect_contains "macos --local exports CARGO_INCREMENTAL=1" "$out" "INC=1"
expect_contains "macos --local defaults to macos-local" "$out" "--out artifacts/packages/macos-local"

run_case scripts/package-macos.sh some-out --local
expect_rc "macos OUT --local succeeds" zero "$rc" "$out"
expect_contains "macos OUT --local exports LTO=off" "$out" "LTO=off"
expect_contains "macos OUT --local keeps the given OUT" "$out" "--out some-out"

run_case scripts/package-macos.sh
expect_rc "macos default succeeds" zero "$rc" "$out"
expect_contains "macos default exports no overrides" "$out" "LTO= CGU= INC="
expect_contains "macos default goes to macos-next" "$out" "--out artifacts/packages/macos-next"

run_case scripts/package-macos.sh --bogus
expect_rc "macos bad argument exits 2" two "$rc" "$out"

run_case scripts/package-macos.sh a b
expect_rc "macos two OUTs exit 2" two "$rc" "$out"

# --- package-mobile.sh: iOS targets -------------------------------------------------------------------------
run_case scripts/package-mobile.sh ios-simulator --local --no-install
expect_rc "ios-simulator --local succeeds" zero "$rc" "$out"
expect_contains "ios-simulator --local exports LTO=off" "$out" "LTO=off"
expect_contains "ios-simulator --local exports CODEGEN_UNITS=16" "$out" "CGU=16"
expect_contains "ios-simulator --local exports CARGO_INCREMENTAL=1" "$out" "INC=1"

run_case scripts/package-mobile.sh ios-simulator --no-install
expect_rc "ios-simulator default succeeds" zero "$rc" "$out"
expect_contains "ios-simulator default exports no overrides" "$out" "LTO= CGU= INC="

run_case scripts/package-mobile.sh ios-device --local --no-install
expect_rc "ios-device --local succeeds" zero "$rc" "$out"
expect_contains "ios-device --local exports LTO=off" "$out" "LTO=off"
expect_contains "ios-device --local exports CODEGEN_UNITS=16" "$out" "CGU=16"

run_case scripts/package-mobile.sh ios-device --local --install
expect_rc "ios-device --local --install refused with exit 2" two "$rc" "$out"
expect_contains "ios-device refusal names the iPad" "$out" "never installed on the physical iPad"
expect_not_contains "ios-device refusal happens before nsh" "$out" "NSH_ARGS:"

# --- package-mobile.sh: Android takes no --local ------------------------------------------------------------
run_case scripts/package-mobile.sh android --no-install --local
expect_rc "android --local succeeds" zero "$rc" "$out"
expect_contains "android --local exports nothing" "$out" "NSH_ENV LTO= CGU= INC="
expect_contains "android --local prints the ignored note" "$out" "ignored for android"

run_case scripts/package-mobile.sh all --no-install --local
expect_rc "all --local succeeds" zero "$rc" "$out"
first_env=$(printf '%s\n' "$out" | grep NSH_ENV | head -1)
second_env=$(printf '%s\n' "$out" | grep NSH_ENV | sed -n '2p')
expect_contains "all --local: iOS (first) gets LTO=off" "$first_env" "LTO=off"
expect_contains "all --local: iOS (first) gets CODEGEN_UNITS=16" "$first_env" "CGU=16"
expect_contains "all --local: Android (second) gets no overrides" "$second_env" "NSH_ENV LTO= CGU= INC="
expect_contains "all --local prints the android note" "$out" "ignored for android"

run_case scripts/package-mobile.sh ios-simulator --no-install --bogus
expect_rc "mobile bad argument exits 2" two "$rc" "$out"

run_case scripts/package-mobile.sh
expect_rc "mobile no arguments exits 2" two "$rc" "$out"

# --- the physical phone guards: refused before any device is touched ---------------------------------------------
extra_env=
run_case scripts/device-test.sh phone x.test.tsx
expect_rc "device-test phone without HOORSE_PHONE_ADB exits 2" two "$rc" "$out"
expect_contains "device-test phone names HOORSE_PHONE_ADB" "$out" "HOORSE_PHONE_ADB is not set"
extra_env="HOORSE_PHONE_ADB=adb-TEST._adb-tls-connect._tcp"
run_case scripts/device-test.sh phone x.test.tsx
expect_rc "device-test phone without a window exits 2" two "$rc" "$out"
expect_contains "device-test phone names HOORSE_PHONE_WINDOW_END" "$out" "HOORSE_PHONE_WINDOW_END is not set"
extra_env="HOORSE_PHONE_ADB=adb-TEST._adb-tls-connect._tcp HOORSE_PHONE_WINDOW_END=1"
run_case scripts/device-test.sh phone x.test.tsx
[ "$rc" = 3 ] && ok "device-test phone after its window exits 3" || { bad "device-test phone after its window (rc=$rc, want 3)"; echo "  output: $(echo "$out" | head -3)"; }
expect_contains "device-test phone after its window says so" "$out" "the phone window has ended"
extra_env=
run_case scripts/package-mobile.sh android --no-install --device phone
expect_rc "package-mobile --device phone without HOORSE_PHONE_ADB exits 2" two "$rc" "$out"
extra_env="HOORSE_PHONE_ADB=adb-TEST._adb-tls-connect._tcp"
run_case scripts/package-mobile.sh android --no-install --device phone
expect_rc "package-mobile --device phone without a window exits 2" two "$rc" "$out"
extra_env="HOORSE_PHONE_ADB=adb-TEST._adb-tls-connect._tcp HOORSE_PHONE_WINDOW_END=1"
run_case scripts/package-mobile.sh android --no-install --device phone
[ "$rc" = 3 ] && ok "package-mobile --device phone after its window exits 3" || { bad "package-mobile --device phone after its window (rc=$rc, want 3)"; echo "  output: $(echo "$out" | head -3)"; }
extra_env=
if [ "$fail" = 0 ]; then echo "package-local-test: PASS"; else echo "package-local-test: FAIL"; fi
exit "$fail"
