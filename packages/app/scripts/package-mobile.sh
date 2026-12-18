#!/bin/sh
# Packages Hoorse nsh for iPad and Android, installs it on the headless test devices, and builds the signed
# build for the physical iPad. Never opens Simulator.app and touches the physical phone only with --device phone,
# inside the window HOORSE_PHONE_WINDOW_END sets. See docs/mobile.md.
#
#   scripts/package-mobile.sh ios-simulator [--no-install] [--local]  .app for the iPad simulator, installed and launched
#   scripts/package-mobile.sh android [--no-install]        APK (arm64-v8a), installed and launched on emulator-5554
#       [--device SERIAL|phone]                             ... or on another running emulator (emulator-5560: AVD
#                                                           hoorse-nsh-push, Google APIs, for push), or on the physical
#                                                           phone (phone) until the window HOORSE_PHONE_WINDOW_END sets
#   scripts/package-mobile.sh android --beta [--beta-build N] [--no-install]   Hoorse Beta (see below)
#   scripts/package-mobile.sh android --trustme [--beta-build N] [--no-install]   Trustme (see below)
#   scripts/package-mobile.sh ios-simulator --trustme [--beta-build N] [--no-install]   Trustme for the simulator
#   scripts/package-mobile.sh all [--no-install]            both of the above
#   scripts/package-mobile.sh ios-profile                   create the development profile (ACCOUNT CHANGE, guarded)
#   scripts/package-mobile.sh ios-device [--install] [--local]   signed .ipa for the physical iPad; --install also installs it
#   scripts/package-mobile.sh ios-device --no-sign             an unsigned .app, for a host with no signing identity
#   scripts/package-mobile.sh ios-device --beta [--beta-build N] [--no-sign]   Hoorse Beta for the iPad (see below)
#   scripts/package-mobile.sh ios-device --trustme [--beta-build N] [--no-sign]   Trustme for iOS devices (never installed here)
#
# --local (opt-in): package the iOS targets with CARGO_PROFILE_RUNNER_LTO=off,
# CARGO_PROFILE_RUNNER_CODEGEN_UNITS=16 and CARGO_INCREMENTAL=1 for a much faster rebuild.
# `ios-simulator --local` still installs on the headless simulator. No --local build is used for
# benchmarks or on the physical devices (ignored for android; refused for ios-device --install).
#
# android --beta: Hoorse Beta, a second app next to Hoorse: application id com.ragokan.hoorse.beta, label "Hoorse Beta", the same
# release key (the signing step is the host's that holds it, as for Hoorse's APK). ios-device --beta is the iPad's: bundle id
# com.ragokan.hoorse.beta (the team's wildcard profile covers it, so no App ID is registered), the beta's icon, its .app in
# artifacts/mobile/package/ios-device-beta/. The manifest is made from nsh.json
# by scripts/channel.mjs inside the target's mirror, so nsh.json itself never changes. N is the beta's number: 0.1.0 beta 1 is
# build 101000001 (the default). Push: google-services.json is read for the package's own client
# (com.ragokan.hoorse.beta has its own Android client in the Firebase project). Its APK goes to artifacts/mobile/package/android-beta/.
#
# --trustme: Trustme, the household's app (UPDATE.md#trustme): application/bundle id com.ragokan.trustme.nsh, label
# "Trustme", its own icon, data folder and Keychain names, and the hoorse-trustme resolve condition; its manifest is made
# by scripts/channel.mjs inside the target's mirror, so nsh.json itself never changes. It carries Hoorse's version and
# build unless --beta-build N puts it on the beta train. Output goes to artifacts/mobile/package/android-trustme/,
# ios-simulator-trustme/ and ios-device-trustme/. Android requires a google-services.json client for
# com.ragokan.trustme.nsh (or HOORSE_NSH_ALLOW_NO_PUSH=1 for a no-push build). Before installing over an existing
# com.ragokan.trustme.nsh, the installed app's signing certificate is compared with the APK's (apksigner); a mismatch
# refuses without uninstalling anything. Trustme's iOS build is never installed on the iPad by this script.
#
# Output goes to artifacts/mobile/package/ (git-ignored); launch screenshots to
# artifacts/mobile/package/<ios|android>-launch.png.
#
# Environment:
#   NSH_PACKAGE_ARGS     extra arguments for every `nsh package` (e.g. Android signing --keystore/--key-alias).
#                        Not for push: the Firebase libraries and manifest entries come from
#                        ext/hoorse-push's Cargo metadata ([package.metadata.nsh.android] libraries/application
#                        in ext/hoorse-push/Cargo.toml), not from nsh.json or NSH_PACKAGE_ARGS.
#   GOOGLE_SERVICES_FILE  absolute path to google-services.json for Android push (it holds Android clients
#                        for com.ragokan.hoorse, com.ragokan.hoorse.beta and a Trustme client for
#                        com.ragokan.trustme.nsh). Default:
#                        $HOME/.config/hoorse/secrets/google-services.json, outside the repo on every build host. Android packaging fails
#                        without one (see resolve_push_config).
#   HOORSE_NSH_ALLOW_NO_PUSH  =1 allows `android` packaging with no google-services.json (the APK then has
#                        no push). Benches and CI only; device builds must have push.
#   ABI                  Android ABIs (default arm64-v8a: the emulator and every current phone)
#   LAUNCH_WAIT          seconds between launch and screenshot (default 8)
#   IOS_PROFILE, IOS_SIGN_IDENTITY   override the profile and identity ios-device picks
#   HOORSE_PHONE_ADB     the phone's adb service name (adb-<serial>-<id>._adb-tls-connect._tcp) for --device phone
#   HOORSE_PHONE_WINDOW_END  the epoch second the phone window ends; --device phone refuses after it
#   HOORSE_IPAD_UDID     the iPad's UDID for ios-device and ios-profile
#   HOORSE_APPLE_TEAM    the paid Apple team ID that signs device builds (ios-device, ios-profile)
#                        All of these may also be set in ~/.config/hoorse/devices.env, which is sourced when present.
#
# Install, launch and screenshot take the same per-device lock as scripts/device-test.sh, so they never run
# while another agent's `nsh test --target ...` holds the device.
#
# Never use `nsh package --run`: it installs on the first device adb lists, which can be a physical phone.
#
# Each `nsh package` runs in a mirror checkout per target (scripts/mirror.sh), one at a time per target, so it
# never clobbers the main tree's .nsh/rust workspace (or another agent's headless `nsh test`).
set -e
cd "$(dirname "$0")/.."
root=$(pwd)
. "$root/scripts/mirror.sh"
if [ -f "$HOME/.config/hoorse/devices.env" ]; then . "$HOME/.config/hoorse/devices.env"; fi

ANDROID_EMU=emulator-5554                       # AVD "hoorse-nsh-phone"
PHONE=${HOORSE_PHONE_ADB:-}                     # the physical phone (env/devices.env): only with --device phone
PHONE_UNTIL=${HOORSE_PHONE_WINDOW_END:-}        # the epoch second the phone window ends (env/devices.env)
IPAD=${HOORSE_IPAD_UDID:-}                      # the physical iPad (env/devices.env)
TEAM=${HOORSE_APPLE_TEAM:-}                     # the paid Apple team ID that signs device builds (env/devices.env)
sdk="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
adb="$sdk/platform-tools/adb"
out="$root/artifacts/mobile/package"
profiles_dir="$HOME/Library/Developer/Xcode/UserData/Provisioning Profiles"
launch_wait=${LAUNCH_WAIT:-8}
extra_args=${NSH_PACKAGE_ARGS:-}

app_id=$(plutil -extract id raw -o - nsh.json)
ios_out=$out/ios-device
ios_sim_out=$out/ios-simulator
no_sign=
if [ -z "${JAVA_HOME:-}" ] && [ -d "$HOME/Library/Java/JavaVirtualMachines/jdk-21.0.13.1+2/Contents/Home" ]; then
  export JAVA_HOME="$HOME/Library/Java/JavaVirtualMachines/jdk-21.0.13.1+2/Contents/Home"
fi

usage() {
  sed -n '2,/^set -e/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//' >&2
  exit 2
}

# --- the per-device lock of scripts/device-test.sh -----------------------------------------------------------
held=
acquire_lock() {
  lock="${TMPDIR:-/tmp}/hoorse-nsh-device-$1.lock"
  mirror_lock "$lock"
  held="$lock"
}
release_lock() { if [ -n "$held" ]; then rm -rf "$held"; held=; fi; }

# --- nsh package in the target's mirror, one packaging per target at a time --------------------------------
pkg_held=
mirror_package_begin() {
  pkg_lock="${TMPDIR:-/tmp}/hoorse-nsh-package-$1.lock"
  mirror_lock "$pkg_lock"
  pkg_held="$pkg_lock"
  mirror_sync "package-$1"
}
mirror_package_end() { if [ -n "$pkg_held" ]; then rm -rf "$pkg_held"; pkg_held=; fi; }
# `nsh package` in the mirror, for the iOS targets: with --local, under cargo's CARGO_PROFILE_RUNNER_*
# profile overrides (see the header). Android does not use the runner profile, so it calls nsh directly.
mirror_nsh_package() {
  if [ -n "$local_profile" ]; then
    (cd "$mirror" && CARGO_PROFILE_RUNNER_LTO=off CARGO_PROFILE_RUNNER_CODEGEN_UNITS=16 CARGO_INCREMENTAL=1 nsh package "$@")
  else
    (cd "$mirror" && nsh package "$@")
  fi
}
tmp=$(mktemp -d)
cleanup() { release_lock; mirror_package_end; rm -rf "$tmp"; }
trap cleanup EXIT INT TERM

first_app() { ls -d "$1"/*.app 2>/dev/null | head -1; }

# Writes the target's manifest into its mirror: the selected channel's, when there is one, and for an iOS target the
# hoorse-no-bundled-fonts resolve condition (iOS bundles no font: the app draws the system font and the package holds
# no font file; the Mac and Android ship the fonts). The next mirror_sync puts Hoorse's manifest back.
write_channel_manifest() {
  if [ -z "$channel" ]; then
    :
  elif [ -n "$has_beta_build" ] || [ "$channel" = beta ]; then
    node scripts/channel.mjs "$channel" nsh.json "$1" --beta-build "$beta_build"
  else
    node scripts/channel.mjs "$channel" nsh.json "$1"
  fi
  # The Trustme server (TRUSTME_SERVER_FILE) goes into the mirror's bundle sources; the mirror sync puts the committed file back.
  if [ "$channel" = trustme ]; then
    node scripts/channel.mjs trustme --write-server "$(dirname "$1")/src/trustme/connect/server.ts"
  fi
  if [ "$2" = ios ]; then
    node scripts/no-bundled-fonts.mjs "$1"
  fi
}

# Android signing-certificate guard for Trustme: installing over the old com.ragokan.trustme.nsh is safe only when the
# signing certificate matches. Nothing is uninstalled; a mismatch (or an unreadable certificate) refuses.
find_apksigner() {
  if command -v apksigner > /dev/null 2>&1; then command -v apksigner; return 0; fi
  last=
  for candidate in "$sdk"/build-tools/*/apksigner; do
    [ -x "$candidate" ] && last=$candidate
  done
  [ -n "$last" ] && { echo "$last"; return 0; }
  return 1
}
apk_cert_digests() {
  "$1" verify --print-certs "$2" 2> /dev/null \
    | sed -n 's/^Signer #[0-9][0-9]* certificate SHA-256 digest: //p' \
    | tr 'A-F' 'a-f' | sort | tr '\n' ' '
}
verify_android_signing_cert() {
  serial=$1; apk=$2; pkg=$3
  installed=$("$adb" -s "$serial" shell pm path "$pkg" 2> /dev/null | tr -d '\r' | sed -n 's/^package://p' | head -1)
  [ -n "$installed" ] || return 0
  signer=$(find_apksigner) || { echo "error: apksigner is needed to check the signing certificate of the installed $pkg" >&2; return 1; }
  if ! "$adb" -s "$serial" pull "$installed" "$tmp/installed.apk" > /dev/null 2>&1; then
    echo "error: could not read the installed $pkg APK to compare its signing certificate; refusing to install" >&2
    return 1
  fi
  installed_digests=$(apk_cert_digests "$signer" "$tmp/installed.apk")
  apk_digests=$(apk_cert_digests "$signer" "$apk")
  if [ -z "$installed_digests" ] || [ -z "$apk_digests" ]; then
    echo "error: could not read the signing certificate of the installed $pkg or the new APK; refusing to install" >&2
    return 1
  fi
  if [ "$installed_digests" != "$apk_digests" ]; then
    echo "error: refusing to install $pkg over the existing app: its signing certificate ($installed_digests) differs from the APK's ($apk_digests)." >&2
    echo "  The old app was left untouched; this script never uninstalls an app. Ask the manager how to replace it." >&2
    return 1
  fi
}

# --- iOS simulator -------------------------------------------------------------------------------------------
ios_simulator() {
  echo "== package for the iOS simulator"
  # shellcheck disable=SC2086
  mirror_package_begin ios-simulator
  write_channel_manifest "$mirror/nsh.json" ios
  mirror_nsh_package --target ios-simulator --out "$ios_sim_out" $extra_args
  if [ -n "$channel" ]; then
    ios_channel_icon "$(first_app "$ios_sim_out")"
    codesign --force --sign - "$(first_app "$ios_sim_out")"
  fi
  mirror_package_end
  node scripts/check-package-fakes.mjs "$ios_sim_out"/*.app
  node scripts/check-bundled-fonts.mjs --none "$ios_sim_out"/*.app
  [ "$install" = 1 ] || return 0
  app=$(first_app "$ios_sim_out")
  acquire_lock ios
  IOS_SIM=$(ios_simulator_udid "Hoorse NSH iPad") || IOS_SIM=
  [ -n "$IOS_SIM" ] || { echo "error: no available iOS simulator named \"Hoorse NSH iPad\" on $(hostname -s)" >&2; exit 4; }
  xcrun simctl bootstatus "$IOS_SIM" -b > /dev/null   # boots it headless if it is shut down
  xcrun simctl install "$IOS_SIM" "$app"
  xcrun simctl terminate "$IOS_SIM" "$app_id" 2> /dev/null || true
  xcrun simctl launch "$IOS_SIM" "$app_id"
  sleep "$launch_wait"
  xcrun simctl io "$IOS_SIM" screenshot "$out/ios-launch.png" 2> /dev/null
  release_lock
  echo "screenshot: $out/ios-launch.png"
}

# --- Android -------------------------------------------------------------------------------------------------
# Push preflight, run once from the main dispatch for android|all before any target builds (so `all` does
# not package iOS first and only then fail): resolve the Firebase config (git-ignored both ends)
# from GOOGLE_SERVICES_FILE (an absolute path) else $HOME/.config/hoorse/secrets/google-services.json into
# $google_services_file, and fail without one. Without the values the APK builds but push never registers
# ("Firebase is not configured"), so a device build must not pass silently. The only escape is
# HOORSE_NSH_ALLOW_NO_PUSH=1 (benches and CI only).
resolve_push_config() {
  google_services_file=${GOOGLE_SERVICES_FILE:-$HOME/.config/hoorse/secrets/google-services.json}
  if [ ! -f "$google_services_file" ]; then
    if [ "${HOORSE_NSH_ALLOW_NO_PUSH:-}" = 1 ]; then
      echo "note: no google-services.json found ($google_services_file missing): this APK has no push" >&2
    else
      echo "error: Android push requires a Firebase config; $google_services_file does not exist." >&2
      echo "  set GOOGLE_SERVICES_FILE=<absolute path to google-services.json>, or" >&2
      echo "  place one at $HOME/.config/hoorse/secrets/google-services.json" >&2
      echo "  (or run with HOORSE_NSH_ALLOW_NO_PUSH=1 to build without push; benches and CI only)" >&2
      exit 1
    fi
  fi
}

android() {
  # $google_services_file was resolved by resolve_push_config in the dispatch preflight.
  mirror_package_begin android
  write_channel_manifest "$mirror/nsh.json" android
  if [ -f "$google_services_file" ]; then
    mkdir -p "$mirror/android/res/values"
    node ext/hoorse-push/android/google-services.mjs "$google_services_file" "$mirror/android/res/values/google-services.xml" "$app_id"
  else
    rm -f "$mirror/android/res/values/google-services.xml"
  fi
  echo "== package an APK"
  # shellcheck disable=SC2086
  (cd "$mirror" && nsh package --target android --abi "${ABI:-arm64-v8a}" --out "$apk_out" $extra_args)
  mirror_package_end
  node scripts/check-package-fakes.mjs "$apk_out"/*.apk
  node scripts/check-bundled-fonts.mjs "$apk_out"/*.apk
  [ "$install" = 1 ] || return 0
  lock_name=android
  case "$ANDROID_EMU" in
    emulator-5554) ;;
    emulator-*) lock_name="android-$ANDROID_EMU" ;;
    "$PHONE")
      [ "$(date +%s)" -lt "$PHONE_UNTIL" ] || { echo "the phone window has ended ($(date -r "$PHONE_UNTIL" +%H:%M))" >&2; exit 3; }
      lock_name=phone ;;
    *) echo "refusing $ANDROID_EMU: only emulators, or the physical phone as --device phone" >&2; exit 1 ;;
  esac
  apk=$(ls "$apk_out"/*.apk | head -1)
  acquire_lock "$lock_name"
  if [ "$ANDROID_EMU" != emulator-5554 ]; then
    "$adb" -s "$ANDROID_EMU" get-state > /dev/null 2>&1 || { echo "$ANDROID_EMU is not connected" >&2; exit 1; }
  elif ! "$adb" -s "$ANDROID_EMU" get-state > /dev/null 2>&1; then
    nohup "$sdk/emulator/emulator" -avd hoorse-nsh-phone -no-window -no-audio -no-boot-anim -no-snapshot-save \
      -gpu swiftshader_indirect > "${TMPDIR:-/tmp}/hoorse-nsh-emulator.log" 2>&1 &
    "$adb" -s "$ANDROID_EMU" wait-for-device
  fi
  until [ "$("$adb" -s "$ANDROID_EMU" shell getprop sys.boot_completed 2> /dev/null | tr -d '\r')" = 1 ]; do sleep 2; done
  if [ "$channel" = trustme ]; then
    verify_android_signing_cert "$ANDROID_EMU" "$apk" "$app_id"
  fi
  "$adb" -s "$ANDROID_EMU" install -r "$apk"
  "$adb" -s "$ANDROID_EMU" shell am force-stop "$app_id"
  # --pct-syskeys 0: monkey refuses to start on a device with no hardware keys (the Pixel AVDs) otherwise.
  "$adb" -s "$ANDROID_EMU" shell monkey -p "$app_id" -c android.intent.category.LAUNCHER --pct-syskeys 0 1 > /dev/null
  sleep "$launch_wait"
  "$adb" -s "$ANDROID_EMU" exec-out screencap -p > "$out/android-launch.png"
  echo "pid: $("$adb" -s "$ANDROID_EMU" shell pidof "$app_id" | tr -d '\r')"
  release_lock
  echo "screenshot: $out/android-launch.png"
}

# --- the physical iPad ----------------------------------------------------------------------------------------
# The development profile of $app_id, Xcode-managed. The team's wildcard profile ("iOS Team Provisioning Profile: *",
# application identifier TEAM.*) is the one used: the app has no capability that needs an explicit App ID, so no
# App ID is registered. An explicit TEAM.<id> profile wins if one exists. Only a profile of TEAM that lists the
# iPad and has not expired is taken.
find_profile() {
  if [ -n "${IOS_PROFILE:-}" ]; then echo "$IOS_PROFILE"; return 0; fi
  now=$(date +%s)
  for want in "$TEAM.$app_id" "$TEAM.*"; do
    for f in "$profiles_dir"/*.mobileprovision; do
      [ -e "$f" ] || continue
      security cms -D -i "$f" > "$tmp/p.plist" 2> /dev/null || continue
      [ "$(plutil -extract Entitlements.application-identifier raw -o - "$tmp/p.plist" 2> /dev/null)" = "$want" ] || continue
      plutil -extract ProvisionedDevices json -o - "$tmp/p.plist" 2> /dev/null | grep -q "$IPAD" || continue
      exp=$(plutil -extract ExpirationDate raw -o - "$tmp/p.plist" 2> /dev/null)
      exp=$(date -j -u -f '%Y-%m-%dT%H:%M:%SZ' "$exp" +%s 2> /dev/null || echo 0)
      [ "$exp" -gt "$now" ] || continue
      echo "$f"
      return 0
    done
  done
  return 1
}

# The keychain identity whose certificate is in the profile. This keychain holds two identities with the same
# name, so codesign needs the SHA-1 hash, not the name.
find_identity() {
  if [ -n "${IOS_SIGN_IDENTITY:-}" ]; then echo "$IOS_SIGN_IDENTITY"; return 0; fi
  security cms -D -i "$1" > "$tmp/p.plist"
  valid=$(security find-identity -v -p codesigning | awk '/Apple Development/ { print $2 }')
  i=0
  while plutil -extract "DeveloperCertificates.$i" raw -o - "$tmp/p.plist" > "$tmp/c.b64" 2> /dev/null; do
    sha=$(base64 -D < "$tmp/c.b64" | openssl x509 -inform DER -noout -fingerprint -sha1 | sed 's/.*=//; s/://g')
    for v in $valid; do if [ "$v" = "$sha" ]; then echo "$sha"; return 0; fi; done
    i=$((i + 1))
  done
  return 1
}

# Registers the App ID and creates the development profile through Xcode's automatic signing, headless, with a
# throwaway project (no Xcode window). THIS CHANGES THE DEVELOPER ACCOUNT (one App ID, one profile): the account
# holder approves it with HOORSE_NSH_ALLOW_PROVISIONING=1. It adds a profile file to the profiles directory and
# leaves the existing ones alone.
ios_profile() {
  if [ "${HOORSE_NSH_ALLOW_PROVISIONING:-}" != 1 ]; then
    echo "ios-profile registers App ID $app_id in team $TEAM and creates a development profile (xcodebuild" >&2
    echo "-allowProvisioningUpdates). It changes the developer account: run again with HOORSE_NSH_ALLOW_PROVISIONING=1." >&2
    exit 1
  fi
  [ -n "$IPAD" ] || { echo "HOORSE_IPAD_UDID is not set: add the iPad's UDID to the environment or ~/.config/hoorse/devices.env" >&2; exit 2; }
  [ -n "$TEAM" ] || { echo "HOORSE_APPLE_TEAM is not set: add the paid Apple team ID to the environment or ~/.config/hoorse/devices.env" >&2; exit 2; }
  mkdir -p "$tmp/stub/SignStub.xcodeproj"
  cat > "$tmp/stub/main.swift" << 'SWIFT'
import UIKit

final class AppDelegate: UIResponder, UIApplicationDelegate {
    var window: UIWindow?
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        window = UIWindow(frame: UIScreen.main.bounds)
        window?.rootViewController = UIViewController()
        window?.makeKeyAndVisible()
        return true
    }
}

UIApplicationMain(CommandLine.argc, CommandLine.unsafeArgv, nil, NSStringFromClass(AppDelegate.self))
SWIFT
  cat > "$tmp/stub/pbx.in" << 'PBX'
// !$*UTF8*$!
{
	archiveVersion = 1;
	classes = {
	};
	objectVersion = 56;
	objects = {
		A10000000000000000000001 = {isa = PBXBuildFile; fileRef = A10000000000000000000002; };
		A10000000000000000000002 = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = main.swift; sourceTree = "<group>"; };
		A10000000000000000000003 = {isa = PBXFileReference; explicitFileType = wrapper.application; includeInIndex = 0; path = SignStub.app; sourceTree = BUILT_PRODUCTS_DIR; };
		A10000000000000000000004 = {isa = PBXFrameworksBuildPhase; buildActionMask = 2147483647; files = (); runOnlyForDeploymentPostprocessing = 0; };
		A10000000000000000000005 = {isa = PBXGroup; children = (A10000000000000000000002, A10000000000000000000006); sourceTree = "<group>"; };
		A10000000000000000000006 = {isa = PBXGroup; children = (A10000000000000000000003); name = Products; sourceTree = "<group>"; };
		A10000000000000000000007 = {
			isa = PBXNativeTarget;
			buildConfigurationList = A10000000000000000000008;
			buildPhases = (A10000000000000000000009, A10000000000000000000004, A1000000000000000000000A);
			buildRules = ();
			dependencies = ();
			name = SignStub;
			productName = SignStub;
			productReference = A10000000000000000000003;
			productType = "com.apple.product-type.application";
		};
		A1000000000000000000000B = {
			isa = PBXProject;
			attributes = {BuildIndependentTargetsInParallel = 1; LastUpgradeCheck = 2700; TargetAttributes = {A10000000000000000000007 = {CreatedOnToolsVersion = 27.0; DevelopmentTeam = __TEAM__;};};};
			buildConfigurationList = A1000000000000000000000C;
			compatibilityVersion = "Xcode 14.0";
			developmentRegion = en;
			hasScannedForEncodings = 0;
			knownRegions = (en, Base);
			mainGroup = A10000000000000000000005;
			productRefGroup = A10000000000000000000006;
			projectDirPath = "";
			projectRoot = "";
			targets = (A10000000000000000000007);
		};
		A1000000000000000000000A = {isa = PBXResourcesBuildPhase; buildActionMask = 2147483647; files = (); runOnlyForDeploymentPostprocessing = 0; };
		A10000000000000000000009 = {isa = PBXSourcesBuildPhase; buildActionMask = 2147483647; files = (A10000000000000000000001); runOnlyForDeploymentPostprocessing = 0; };
		A1000000000000000000000D = {isa = XCBuildConfiguration; buildSettings = {ALWAYS_SEARCH_USER_PATHS = NO; CLANG_ENABLE_MODULES = YES; IPHONEOS_DEPLOYMENT_TARGET = 15.0; ONLY_ACTIVE_ARCH = YES; SDKROOT = iphoneos; SWIFT_VERSION = 5.0; }; name = Debug; };
		A1000000000000000000000E = {isa = XCBuildConfiguration; buildSettings = {ALWAYS_SEARCH_USER_PATHS = NO; CLANG_ENABLE_MODULES = YES; IPHONEOS_DEPLOYMENT_TARGET = 15.0; SDKROOT = iphoneos; SWIFT_VERSION = 5.0; }; name = Release; };
		A1000000000000000000000F = {isa = XCBuildConfiguration; buildSettings = {CODE_SIGN_STYLE = Automatic; CURRENT_PROJECT_VERSION = 1; DEVELOPMENT_TEAM = __TEAM__; GENERATE_INFOPLIST_FILE = YES; INFOPLIST_KEY_UILaunchScreen_Generation = YES; MARKETING_VERSION = 0.1.0; PRODUCT_BUNDLE_IDENTIFIER = __BUNDLE_ID__; PRODUCT_NAME = "$(TARGET_NAME)"; SWIFT_EMIT_LOC_STRINGS = NO; TARGETED_DEVICE_FAMILY = "1,2"; }; name = Debug; };
		A10000000000000000000010 = {isa = XCBuildConfiguration; buildSettings = {CODE_SIGN_STYLE = Automatic; CURRENT_PROJECT_VERSION = 1; DEVELOPMENT_TEAM = __TEAM__; GENERATE_INFOPLIST_FILE = YES; INFOPLIST_KEY_UILaunchScreen_Generation = YES; MARKETING_VERSION = 0.1.0; PRODUCT_BUNDLE_IDENTIFIER = __BUNDLE_ID__; PRODUCT_NAME = "$(TARGET_NAME)"; SWIFT_EMIT_LOC_STRINGS = NO; TARGETED_DEVICE_FAMILY = "1,2"; }; name = Release; };
		A10000000000000000000008 = {isa = XCConfigurationList; buildConfigurations = (A1000000000000000000000F, A10000000000000000000010); defaultConfigurationIsVisible = 0; defaultConfigurationName = Release; };
		A1000000000000000000000C = {isa = XCConfigurationList; buildConfigurations = (A1000000000000000000000D, A1000000000000000000000E); defaultConfigurationIsVisible = 0; defaultConfigurationName = Release; };
	};
	rootObject = A1000000000000000000000B;
}
PBX
  sed -e "s/__TEAM__/$TEAM/g" -e "s/__BUNDLE_ID__/$app_id/g" "$tmp/stub/pbx.in" > "$tmp/stub/SignStub.xcodeproj/project.pbxproj"
  rm "$tmp/stub/pbx.in"
  plutil -lint "$tmp/stub/SignStub.xcodeproj/project.pbxproj" > /dev/null
  echo "== xcodebuild -allowProvisioningUpdates for $app_id on the iPad ($IPAD)"
  (cd "$tmp/stub" && xcodebuild -project SignStub.xcodeproj -scheme SignStub -configuration Debug \
    -destination "id=$IPAD" -derivedDataPath "$tmp/dd" -allowProvisioningUpdates build > "$tmp/xcodebuild.log" 2>&1) \
    || { tail -40 "$tmp/xcodebuild.log" >&2; exit 1; }
  profile=$(find_profile) || { echo "xcodebuild succeeded but no profile for $TEAM.$app_id was found" >&2; exit 1; }
  echo "profile: $profile"
}

# The channel's icon with a dark variant of its own, or the Dark icon style of iPadOS draws the tile black (scripts/app-icon.mjs).
ios_channel_icon() {
  [ -n "$channel" ] || return 0
  node scripts/app-icon.mjs --ios "$1" "$mirror/nsh.json"
}

ios_device() {
  if [ -z "$no_sign" ]; then
    [ -n "$IPAD" ] || { echo "HOORSE_IPAD_UDID is not set: add the iPad's UDID to the environment or ~/.config/hoorse/devices.env" >&2; exit 2; }
    [ -n "$TEAM" ] || { echo "HOORSE_APPLE_TEAM is not set: add the paid Apple team ID to the environment or ~/.config/hoorse/devices.env" >&2; exit 2; }
    profile=$(find_profile) || {
      echo "No unexpired development profile for $TEAM.$app_id or $TEAM.* that lists the iPad $IPAD in" >&2
      echo "$profiles_dir" >&2
      echo "Create one with: HOORSE_NSH_ALLOW_PROVISIONING=1 scripts/package-mobile.sh ios-profile" >&2
      echo "(The team's Xcode-managed profiles last a year.)" >&2
      exit 1
    }
    identity=$(find_identity "$profile") || { echo "No Apple Development identity in the keychain matches the profile's certificates" >&2; exit 1; }
    echo "== signed package for devices (profile $profile, identity $identity)"
  else
    echo "== unsigned package for devices (the host that holds the signing identity signs it)"
  fi
  rm -rf "$ios_out"
  mirror_package_begin ios-device
  write_channel_manifest "$mirror/nsh.json" ios
  if [ -n "$no_sign" ]; then
    # shellcheck disable=SC2086
    mirror_nsh_package --target ios --out "$ios_out" $extra_args
    ios_channel_icon "$(first_app "$ios_out")"
    mirror_package_end
    node scripts/check-package-fakes.mjs "$ios_out"/*.app
    node scripts/check-bundled-fonts.mjs --none "$ios_out"/*.app
    echo "unsigned: $(first_app "$ios_out")"
    return 0
  fi
  # shellcheck disable=SC2086
  mirror_nsh_package --target ios --sign "$identity" --profile "$profile" --out "$ios_out" $extra_args
  if [ -n "$channel" ]; then
    # The icon is in the bundle's resources, so the signature nsh made no longer covers it: sign again with the same entitlements.
    codesign -d --entitlements - --xml "$(first_app "$ios_out")" 2> /dev/null > "$tmp/ios.entitlements"
    ios_channel_icon "$(first_app "$ios_out")"
    codesign --force --sign "$identity" --entitlements "$tmp/ios.entitlements" "$(first_app "$ios_out")"
  fi
  mirror_package_end
  node scripts/check-package-fakes.mjs "$ios_out"/*.app
  node scripts/check-bundled-fonts.mjs --none "$ios_out"/*.app
  app=$(first_app "$ios_out")
  # nsh takes the entitlements from the profile. From a wildcard profile the application identifier must still come
  # out as TEAM.<id>, never the literal TEAM.*.
  signed=$(codesign -d --entitlements - --xml "$app" 2> /dev/null | plutil -extract application-identifier raw -o - - 2> /dev/null || true)
  if [ "$signed" != "$TEAM.$app_id" ]; then
    echo "$app is signed with application-identifier '$signed', not $TEAM.$app_id" >&2
    exit 1
  fi
  [ "$install" = 1 ] || { echo "to install on the iPad: scripts/package-mobile.sh ios-device --install"; return 0; }
  # Installs only $app_id; never uninstall com.ragokan.hoorse*. An app installed by another team under the same id
  # (the old free team) refuses this install: its application identifier differs. Moving it means
  # backing up its container, uninstalling, installing and restoring; never do that here.
  xcrun devicectl device install app --device "$IPAD" "$app"
  xcrun devicectl device process launch --device "$IPAD" "$app_id"
  xcrun devicectl device info processes --device "$IPAD" 2> /dev/null | grep -i "$(basename "$app" .app | tr -d ' ')" || true
}

# --- main ----------------------------------------------------------------------------------------------------
[ $# -ge 1 ] || usage
cmd=$1
shift
install=
local_profile=
channel=
beta_build=1
has_beta_build=
while [ $# -gt 0 ]; do
  case "$1" in
    --local) local_profile=1 ;;
    --beta) [ -z "$channel" ] || usage; channel=beta ;;
    --trustme) [ -z "$channel" ] || usage; channel=trustme ;;
    --beta-build)
      [ $# -ge 2 ] || usage
      beta_build=$2
      has_beta_build=1
      shift ;;
    --no-install) install=0 ;;
    --no-sign) no_sign=1 ;;
    --install) install=1 ;;
    --device)
      [ $# -ge 2 ] || usage
      case "$2" in
        phone)
          [ -n "$PHONE" ] || { echo "HOORSE_PHONE_ADB is not set: add the phone's adb service name (adb-<serial>-<id>._adb-tls-connect._tcp) to the environment or ~/.config/hoorse/devices.env" >&2; exit 2; }
          [ -n "$PHONE_UNTIL" ] || { echo "HOORSE_PHONE_WINDOW_END is not set: the phone is used only inside a window you grant; set its end (epoch seconds) in the environment or ~/.config/hoorse/devices.env" >&2; exit 2; }
          [ "$(date +%s)" -lt "$PHONE_UNTIL" ] || { echo "the phone window has ended ($(date -r "$PHONE_UNTIL" +%H:%M))" >&2; exit 3; }
          ANDROID_EMU=$PHONE ;;
        *) ANDROID_EMU=$2 ;;
      esac
      shift ;;
    *) usage ;;
  esac
  shift
done
if [ -z "$install" ]; then
  if [ "$cmd" = ios-device ]; then install=0; else install=1; fi   # the physical iPad is only touched on request
fi
if [ "$channel" = trustme ] && [ "$cmd" = ios-device ] && [ "$install" = 1 ]; then
  echo "Trustme's iOS build is built, not installed on the iPad: drop --install" >&2
  exit 2
fi
if [ -n "$local_profile" ] && [ "$cmd" = ios-device ] && [ "$install" = 1 ]; then
  echo "--local builds are never installed on the physical iPad: drop --install or --local" >&2
  exit 2
fi
if [ -n "$local_profile" ] && { [ "$cmd" = android ] || [ "$cmd" = all ]; }; then
  echo "note: --local is ignored for android (Android does not use the runner profile)" >&2
fi
apk_out=$out/android
if [ -n "$no_sign" ] && [ "$cmd" != ios-device ]; then
  echo "--no-sign is for ios-device only" >&2
  exit 2
fi
if [ -n "$no_sign" ] && [ "$install" = 1 ]; then
  echo "an unsigned build can't be installed: drop --install or --no-sign" >&2
  exit 2
fi
if [ -n "$channel" ]; then
  if [ "$channel" = beta ]; then
    case "$cmd" in
      android|ios-device) ;;
      *) echo "--beta is for android and ios-device only (there is no iOS simulator beta)" >&2; exit 2 ;;
    esac
  fi
  case "$cmd" in
    android)
      app_id=$(node scripts/channel.mjs "$channel" --get androidId)
      apk_out=$out/android-$channel ;;
    ios-device)
      app_id=$(node scripts/channel.mjs "$channel" --get iosId)
      ios_out=$out/ios-device-$channel ;;
    ios-simulator)
      app_id=$(node scripts/channel.mjs "$channel" --get iosId)
      ios_sim_out=$out/ios-simulator-$channel ;;
    all)
      app_id=$(node scripts/channel.mjs "$channel" --get androidId)
      apk_out=$out/android-$channel
      ios_sim_out=$out/ios-simulator-$channel ;;
    ios-profile)
      app_id=$(node scripts/channel.mjs "$channel" --get iosId) ;;
    *) usage ;;
  esac
fi
mkdir -p "$out"
case "$cmd" in android|all) resolve_push_config ;; esac
case "$cmd" in
  ios-simulator) ios_simulator ;;
  android) android ;;
  all) ios_simulator; android ;;
  ios-profile) ios_profile ;;
  ios-device) ios_device ;;
  *) usage ;;
esac
