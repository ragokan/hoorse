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
expect_nonzero() { # expect_nonzero <label> <rc> <output>
  if [ "$2" != 0 ]; then ok "$1"; else bad "$1 (rc=0)"; echo "  output: $(echo "$3" | head -3)"; fi
}

sandbox=$(mktemp -d "${TMPDIR:-/tmp}/hoorse-package-local-test.XXXXXX") || exit 1
sandbox=$(cd "$sandbox" && pwd) || exit 1 # as the scripts see $PWD: TMPDIR ends with a slash
trap 'rm -rf "$sandbox"' EXIT INT TERM
tree="$sandbox/repo/packages/app"
bin="$sandbox/bin"
mkdir -p "$tree/scripts" "$sandbox/repo/packages/client/src" "$sandbox/repo/scripts" "$bin" "$sandbox/home"
cp "$root/scripts/package-macos.sh" "$root/scripts/package-mobile.sh" "$root/scripts/device-test.sh" "$root/scripts/mirror.sh" "$root/scripts/check-package-fakes.mjs" "$root/scripts/check-bundled-fonts.mjs" "$root/scripts/no-bundled-fonts.mjs" "$root/scripts/channel.mjs" "$tree/scripts/"
cp "$root/nsh.json" "$root/trustme-theme.json" "$tree/"
# A Trustme package writes its build's server into this file and puts the committed one back.
mkdir -p "$tree/src/trustme/connect" && cp "$root/src/trustme/connect/server.ts" "$tree/src/trustme/connect/"
base_build=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["build"])' "$tree/nsh.json")
beta_build_default=$(cd "$tree" && node scripts/channel.mjs beta --get build)
trustme_beta7=$(cd "$tree" && node scripts/channel.mjs trustme --get build --beta-build 7)
printf 'export const fromSharedClient = true;\n' > "$sandbox/repo/packages/client/src/daemon-client.ts"

cat > "$bin/nsh" <<'STUB'
#!/bin/sh
case " $* " in
  *" --target ios "*|*" --target ios-simulator "*|*" --target android "*)
    grep -q 'fromSharedClient' ../client/src/daemon-client.ts ||
      { echo "Missing shared client beside the mobile app mirror" >&2; exit 1; } ;;
esac
echo "NSH_ARGS: $*"
echo "NSH_ENV LTO=${CARGO_PROFILE_RUNNER_LTO-} CGU=${CARGO_PROFILE_RUNNER_CODEGEN_UNITS-} INC=${CARGO_INCREMENTAL-}"
if [ -f nsh.json ]; then
  python3 -c 'import json
try:
  j = json.load(open("nsh.json"))
  print("NSH_MANIFEST:", j.get("name"), j.get("id"), j.get("build"))
  print("NSH_ICON:", j.get("icon", {}).get("macos"), j.get("icon", {}).get("ios"))
  print("NSH_CONDITIONS:", ",".join(j.get("resolve", {}).get("conditions", [])))
except Exception:
  print("NSH_MANIFEST: unreadable")'
fi
# Leave a fake package for the scripts' post-package checks (check-package-fakes.mjs, check-bundled-fonts.mjs): a bundle
# whose executable is the name the stubbed plutil reports, and for Android an APK holding libnsh.so. The macOS and
# Android packages hold the bundled fonts, as the real builds do; iOS resolves them away (hoorse-no-bundled-fonts).
out= target= prev=
for a in "$@"; do
  case "$prev" in
    --out) out=$a ;;
    --target) target=$a ;;
  esac
  prev=$a
done
fonts='Geist-Variable.woff2 GeistMono-Variable.woff2 Inter-Variable.woff2 OFL-Geist.txt OFL-Inter.txt'
case "$target" in
  macos)
    mkdir -p "$out/Fake.app/Contents/MacOS" "$out/Fake.app/Contents/Resources/nsh/assets/assets/fonts"
    printf 'stub' > "$out/Fake.app/Contents/MacOS/com.example.testapp"
    printf '<plist/>\n' > "$out/Fake.app/Contents/Info.plist"
    for f in $fonts; do printf 'stub' > "$out/Fake.app/Contents/Resources/nsh/assets/assets/fonts/$f"; done ;;
  ios|ios-simulator)
    mkdir -p "$out/Fake.app/nsh/assets"
    printf 'stub' > "$out/Fake.app/com.example.testapp"
    printf '<plist/>\n' > "$out/Fake.app/Info.plist" ;;
  android)
    mkdir -p "$out"
    python3 -c "import zipfile,sys; z=zipfile.ZipFile(sys.argv[1],'w'); z.writestr('lib/arm64-v8a/libnsh.so','stub'); [z.writestr('assets/nsh/assets/assets/fonts/'+f,'stub') for f in sys.argv[2].split()]; z.close()" "$out/fake.apk" "$fonts" ;;
esac
STUB
cat > "$bin/security" <<'STUB'
#!/bin/sh
echo '  1) TESTIDENTITY123 "Apple Development: Test"'
STUB
cat > "$bin/bun" <<'STUB'
#!/bin/sh
case " $* " in
  *" --revision "*) echo "1.5.0+test"; exit 0 ;;
  *" build:binaries "*)
    echo "BUN_BUILD_ARGS: $*"
    target=
    for a in "$@"; do target=$a; done
    mkdir -p "$HOORSE_BINARY_OUT_DIR"
    printf 'stub' > "$HOORSE_BINARY_OUT_DIR/hoorse-$target"
    printf 'stub' > "$HOORSE_BINARY_OUT_DIR/claude-launcher-$target"
    exit 0 ;;
  *" prepare:protocol "*) exit 0 ;;
esac
echo "TESTIDENTITY123"
STUB
# The beta's AOT build runs the CI Bun for scripts/bun-version.txt, found in the cache under HOME.
echo 1.5.0 > "$sandbox/repo/scripts/bun-version.txt"
mkdir -p "$sandbox/home/.cache/hoorse/tools/bun-1.5.0"
cp "$bin/bun" "$sandbox/home/.cache/hoorse/tools/bun-1.5.0/bun"
chmod +x "$sandbox/home/.cache/hoorse/tools/bun-1.5.0/bun"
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
    -u HOORSE_PHONE_ADB -u HOORSE_PHONE_WINDOW_END -u ANDROID_HOME -u ANDROID_SDK_ROOT -u HOORSE_CACHE_DIR \
    PATH="$bin:$PATH" TMPDIR="$sandbox" HOME="$sandbox/home" HOORSE_NSH_MIRRORS="$sandbox/mirrors" HOORSE_NSH_ALLOW_NO_PUSH=1 \
    HOORSE_MAC_SIGN_IDENTITY=TESTIDENTITY123 HOORSE_IPAD_UDID=TESTIPAD HOORSE_APPLE_TEAM=TESTTEAM01 \
    IOS_PROFILE=/nonexistent/profile IOS_SIGN_IDENTITY=TESTIDENTITY123 LAUNCH_WAIT=0 $extra_env \
    sh "$@" 2>&1)
  rc=$?
}

# --- package-macos.sh --------------------------------------------------------------------------------------
run_case scripts/package-macos.sh --local
expect_rc "macos --local succeeds" zero "$rc" "$out"
expect_contains "macos --local exports LTO=off" "$out" "LTO=off"
expect_not_contains "macos keeps the bundled fonts: no no-fonts condition" "$out" "hoorse-no-bundled-fonts"
expect_contains "macos package is checked for its fonts" "$out" "bundled fonts and licences present"
expect_contains "macos --local exports CODEGEN_UNITS=16" "$out" "CGU=16"
expect_contains "macos --local exports CARGO_INCREMENTAL=1" "$out" "INC=1"
expect_contains "macos --local defaults to macos-local" "$out" "--out $tree/artifacts/packages/macos-local"

run_case scripts/package-macos.sh some-out --local
expect_rc "macos OUT --local succeeds" zero "$rc" "$out"
expect_contains "macos OUT --local exports LTO=off" "$out" "LTO=off"
expect_contains "macos OUT --local keeps the given OUT" "$out" "--out $tree/some-out"

run_case scripts/package-macos.sh
expect_rc "macos default succeeds" zero "$rc" "$out"
expect_contains "macos default exports no overrides" "$out" "LTO= CGU= INC="
expect_contains "macos default goes to macos-next" "$out" "--out $tree/artifacts/packages/macos-next"
expect_contains "macos default signs with the identity" "$out" "--sign TESTIDENTITY123"

run_case scripts/package-macos.sh --no-sign
expect_rc "macos --no-sign succeeds" zero "$rc" "$out"
expect_contains "macos --no-sign lets nsh leave the app unsigned" "$out" "NSH_ARGS: package --target macos --id com.ragokan.hoorse --out $tree/artifacts/packages/macos-next"
expect_contains "macos --no-sign points at --sign-only" "$out" "sign it with --sign-only"

run_case scripts/package-macos.sh --bogus
expect_rc "macos bad argument exits 2" two "$rc" "$out"

run_case scripts/package-macos.sh a b
expect_rc "macos two OUTs exit 2" two "$rc" "$out"

run_case scripts/package-macos.sh --beta --no-sign
expect_rc "macos beta with the CI Bun succeeds" zero "$rc" "$out"
expect_contains "macos beta logs bun --revision" "$out" "package-macos: bun 1.5.0+test"
expect_contains "macos beta builds AOT hardened host binary" "$out" "BUN_BUILD_ARGS: run build:binaries --ad-hoc --aot --aot-harden=bounds-checks darwin-"
extra_env="HOORSE_CACHE_DIR=$sandbox/no-cache"
run_case scripts/package-macos.sh --beta --no-sign
expect_nonzero "macos beta without the CI Bun fails loudly" "$rc" "$out"
expect_contains "macos beta missing-Bun message" "$out" "needs the CI Bun 1.5.0 at $sandbox/no-cache/tools/bun-1.5.0/bun"
extra_env=

# --- package-mobile.sh: iOS targets -------------------------------------------------------------------------
run_case scripts/package-mobile.sh ios-simulator --local --no-install
expect_rc "ios-simulator --local succeeds" zero "$rc" "$out"
expect_contains "ios-simulator --local exports LTO=off" "$out" "LTO=off"
expect_contains "ios-simulator builds without the bundled fonts" "$out" "NSH_CONDITIONS: browser,hoorse-nsh-aot,hoorse-no-bundled-fonts"
expect_contains "ios-simulator package is checked for no fonts" "$out" "no bundled fonts or licences"
expect_contains "ios-simulator --local exports CODEGEN_UNITS=16" "$out" "CGU=16"
expect_contains "ios-simulator --local exports CARGO_INCREMENTAL=1" "$out" "INC=1"

run_case scripts/package-mobile.sh ios-simulator --no-install
expect_rc "ios-simulator default succeeds" zero "$rc" "$out"
expect_contains "ios-simulator default exports no overrides" "$out" "LTO= CGU= INC="

run_case scripts/package-mobile.sh ios-device --local --no-install
expect_rc "ios-device --local succeeds" zero "$rc" "$out"
expect_contains "ios-device --local exports LTO=off" "$out" "LTO=off"
expect_contains "ios-device builds without the bundled fonts" "$out" "NSH_CONDITIONS: browser,hoorse-nsh-aot,hoorse-no-bundled-fonts"
expect_contains "ios-device --local exports CODEGEN_UNITS=16" "$out" "CGU=16"

run_case scripts/package-mobile.sh ios-device --local --install
expect_rc "ios-device --local --install refused with exit 2" two "$rc" "$out"
expect_contains "ios-device refusal names the iPad" "$out" "never installed on the physical iPad"
expect_not_contains "ios-device refusal happens before nsh" "$out" "NSH_ARGS:"

# --- package-mobile.sh: Android takes no --local ------------------------------------------------------------
run_case scripts/package-mobile.sh android --no-install --local
expect_rc "android --local succeeds" zero "$rc" "$out"
expect_contains "android --local exports nothing" "$out" "NSH_ENV LTO= CGU= INC="
expect_not_contains "android keeps the bundled fonts: no no-fonts condition" "$out" "hoorse-no-bundled-fonts"
expect_contains "android package is checked for its fonts" "$out" "bundled fonts and licences present"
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

# --- package-macos.sh: --beta and --trustme channels ---------------------------------------------------------
run_case scripts/package-macos.sh --beta --no-sign
expect_rc "macos --beta --no-sign succeeds" zero "$rc" "$out"
expect_contains "macos --beta defaults to macos-beta" "$out" "--out $tree/artifacts/packages/macos-beta"
expect_contains "macos --beta uses the beta manifest" "$out" "NSH_MANIFEST: Hoorse Beta com.ragokan.hoorse.beta $beta_build_default"
expect_contains "macos --beta passes its bundle id" "$out" "--id com.ragokan.hoorse.beta"
expect_contains "macos --beta gives nsh the beta's icon documents" "$out" "NSH_ICON: assets/images/beta/macos/AppIcon.icon assets/images/beta/ios/AppIcon.icon"
expect_contains "macos --beta restores nsh.json" "$(cat "$tree/nsh.json")" '"name": "Hoorse"'

run_case scripts/package-macos.sh --trustme --no-sign
expect_rc "macos --trustme --no-sign succeeds" zero "$rc" "$out"
expect_contains "macos --trustme defaults to macos-trustme" "$out" "--out $tree/artifacts/packages/macos-trustme"
expect_contains "macos --trustme uses Hoorse's build" "$out" "NSH_MANIFEST: Trustme com.ragokan.trustme.nsh $base_build"
expect_contains "macos --trustme passes its bundle id" "$out" "--id com.ragokan.trustme.nsh"
expect_contains "macos --trustme gives nsh Trustme's icon documents" "$out" "NSH_ICON: assets/images/trustme/macos/AppIcon.icon assets/images/trustme/ios/AppIcon.icon"
expect_contains "macos --trustme restores nsh.json" "$(cat "$tree/nsh.json")" '"name": "Hoorse"'
expect_contains "macos --trustme restores the committed server" "$(cmp "$root/src/trustme/connect/server.ts" "$tree/src/trustme/connect/server.ts" && echo same)" "same"

run_case scripts/package-macos.sh --trustme --beta-build 7 --no-sign
expect_rc "macos --trustme --beta-build succeeds" zero "$rc" "$out"
expect_contains "macos --trustme --beta-build takes the beta build" "$out" "NSH_MANIFEST: Trustme com.ragokan.trustme.nsh $trustme_beta7"

run_case scripts/package-macos.sh --beta --trustme
expect_rc "macos --beta --trustme is refused" two "$rc" "$out"
expect_not_contains "macos --beta --trustme refuses before nsh" "$out" "NSH_ARGS:"

# --- package-mobile.sh: --beta and --trustme channels --------------------------------------------------------
run_case scripts/package-mobile.sh android --beta --no-install
expect_rc "android --beta succeeds" zero "$rc" "$out"
expect_contains "android --beta writes to android-beta" "$out" "artifacts/mobile/package/android-beta"
expect_contains "android --beta uses the beta manifest" "$out" "NSH_MANIFEST: Hoorse Beta com.ragokan.hoorse.beta $beta_build_default"

run_case scripts/package-mobile.sh android --trustme --no-install
expect_rc "android --trustme --no-install succeeds" zero "$rc" "$out"
expect_contains "android --trustme writes to android-trustme" "$out" "artifacts/mobile/package/android-trustme"
expect_contains "android --trustme uses the Trustme manifest" "$out" "NSH_MANIFEST: Trustme com.ragokan.trustme.nsh $base_build"

run_case scripts/package-mobile.sh ios-device --trustme --no-sign --no-install
expect_rc "ios-device --trustme --no-sign succeeds" zero "$rc" "$out"
expect_contains "ios-device --trustme writes to ios-device-trustme" "$out" "artifacts/mobile/package/ios-device-trustme/Fake.app"
expect_contains "ios-device --trustme uses the Trustme manifest" "$out" "NSH_MANIFEST: Trustme com.ragokan.trustme.nsh $base_build"
expect_contains "ios-device --trustme gives nsh Trustme's iOS icon document" "$out" "assets/images/trustme/ios/AppIcon.icon"

run_case scripts/package-mobile.sh ios-simulator --trustme --no-install
expect_rc "ios-simulator --trustme succeeds" zero "$rc" "$out"
expect_contains "ios-simulator --trustme writes to ios-simulator-trustme" "$out" "artifacts/mobile/package/ios-simulator-trustme"
expect_contains "ios-simulator --trustme uses the Trustme manifest" "$out" "NSH_MANIFEST: Trustme com.ragokan.trustme.nsh $base_build"
expect_contains "ios-simulator --trustme gives nsh Trustme's iOS icon document" "$out" "assets/images/trustme/ios/AppIcon.icon"

run_case scripts/package-mobile.sh ios-device --trustme --install
expect_rc "ios-device --trustme --install is refused" two "$rc" "$out"
expect_contains "ios-device --trustme refusal names the iPad" "$out" "not installed on the iPad"
expect_not_contains "ios-device --trustme refusal happens before nsh" "$out" "NSH_ARGS:"

run_case scripts/package-mobile.sh ios-simulator --beta --no-install
expect_rc "ios-simulator --beta remains refused" two "$rc" "$out"

run_case scripts/package-mobile.sh all --trustme --no-install
expect_rc "all --trustme --no-install succeeds" zero "$rc" "$out"
expect_contains "all --trustme builds the iOS simulator" "$out" "artifacts/mobile/package/ios-simulator-trustme"
expect_contains "all --trustme builds Android" "$out" "artifacts/mobile/package/android-trustme"

# --- Trustme Android signing-certificate guard (stubbed adb + apksigner; nothing real runs) -------------------
fake_sdk="$sandbox/home/Library/Android/sdk"
mkdir -p "$fake_sdk/platform-tools"
cat > "$fake_sdk/platform-tools/adb" <<'STUB'
#!/bin/sh
echo "ADB: $*" >&2
if [ "${FAKE_ADB_ALLOWED:-}" != 1 ]; then echo "FORBIDDEN: adb $*" >&2; exit 99; fi
case "$*" in
  *"shell pm path "*)
    [ "${FAKE_ADB_INSTALLED:-1}" = 1 ] && echo "package:/data/app/test/base.apk"
    exit 0 ;;
  *" pull "*)
    dest=
    for a in "$@"; do dest=$a; done
    printf 'installed-cert' > "$dest"
    exit 0 ;;
  *"get-state"*) echo device; exit 0 ;;
  *"shell getprop sys.boot_completed"*) echo 1; exit 0 ;;
  *" install -r "*) exit 0 ;;
  *"shell am force-stop"*) exit 0 ;;
  *"shell monkey"*) exit 0 ;;
  *"exec-out screencap"*) printf 'png'; exit 0 ;;
  *"shell pidof"*) echo 1234; exit 0 ;;
esac
exit 0
STUB
cat > "$bin/apksigner" <<'STUB'
#!/bin/sh
last=
for a in "$@"; do last=$a; done
case "$last" in
  *installed.apk) cert=${FAKE_INSTALLED_CERT-newcert}; echo "Source Stamp Signer: certificate SHA-256 digest: stamp" ;;
  *) cert=newcert ;;
esac
[ -n "$cert" ] || exit 0
# build-tools 37 names the signature scheme where the older ones number the signer.
signer=${FAKE_SIGNER_LINE:-Signer_#1}
echo "$(echo "$signer" | tr _ ' ') certificate DN: CN=Test"
echo "$(echo "$signer" | tr _ ' ') certificate SHA-256 digest: $cert"
echo "$(echo "$signer" | tr _ ' ') certificate SHA-1 digest: other"
STUB
chmod +x "$fake_sdk/platform-tools/adb" "$bin/apksigner"

extra_env="FAKE_ADB_ALLOWED=1"
run_case scripts/package-mobile.sh android --trustme --device emulator-5560
expect_rc "android --trustme installs over a matching certificate" zero "$rc" "$out"
expect_contains "matching certificate runs adb install -r" "$out" "ADB: -s emulator-5560 install -r"
expect_not_contains "matching certificate never uninstalls" "$out" "ADB: -s emulator-5560 uninstall"

extra_env="FAKE_ADB_ALLOWED=1 FAKE_INSTALLED_CERT=oldcert"
run_case scripts/package-mobile.sh android --trustme --device emulator-5560
expect_nonzero "android --trustme refuses a mismatched certificate" "$rc" "$out"
expect_contains "mismatched certificate names the certificate" "$out" "signing certificate"
expect_contains "mismatched certificate leaves the old app untouched" "$out" "never uninstalls an app"
expect_not_contains "mismatched certificate never runs install" "$out" "ADB: -s emulator-5560 install -r"
expect_not_contains "mismatched certificate never runs uninstall" "$out" "ADB: -s emulator-5560 uninstall"

# The same certificate as build-tools 37 prints it, and a different one.
extra_env="FAKE_ADB_ALLOWED=1 FAKE_SIGNER_LINE=V3.0_Signer:"
run_case scripts/package-mobile.sh android --trustme --device emulator-5560
expect_rc "build-tools 37: android --trustme installs over a matching certificate" zero "$rc" "$out"
expect_contains "build-tools 37: matching certificate runs adb install -r" "$out" "ADB: -s emulator-5560 install -r"
extra_env="FAKE_ADB_ALLOWED=1 FAKE_SIGNER_LINE=V3.0_Signer: FAKE_INSTALLED_CERT=oldcert"
run_case scripts/package-mobile.sh android --trustme --device emulator-5560
expect_nonzero "build-tools 37: refuses a mismatched certificate" "$rc" "$out"
expect_contains "build-tools 37: the refusal names both certificates" "$out" "(oldcert ) differs from the APK's (newcert )"
expect_not_contains "build-tools 37: mismatched certificate never runs install" "$out" "ADB: -s emulator-5560 install -r"

extra_env="FAKE_ADB_ALLOWED=1 FAKE_INSTALLED_CERT="
run_case scripts/package-mobile.sh android --trustme --device emulator-5560
expect_nonzero "android --trustme refuses a certificate it can't read" "$rc" "$out"
expect_contains "an unreadable certificate says so" "$out" "could not read the signing certificate"
expect_not_contains "an unreadable certificate never runs install" "$out" "ADB: -s emulator-5560 install -r"

extra_env="FAKE_ADB_ALLOWED=1 FAKE_ADB_INSTALLED=0"
run_case scripts/package-mobile.sh android --trustme --device emulator-5560
expect_rc "android --trustme installs cleanly when no old app exists" zero "$rc" "$out"
expect_contains "fresh install runs adb install -r" "$out" "ADB: -s emulator-5560 install -r"
expect_not_contains "fresh install never uninstalls" "$out" "ADB: -s emulator-5560 uninstall"

extra_env=
if [ "$fail" = 0 ]; then echo "package-local-test: PASS"; else echo "package-local-test: FAIL"; fi
exit "$fail"
