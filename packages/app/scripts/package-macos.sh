#!/bin/sh
# Packages Hoorse for macOS (bundle id com.ragokan.hoorse), signed with the keychain's Developer ID identity. An ad hoc signature makes each
# build's code identity its own cdhash, so the Keychain treats every update as a new app and asks again for each item
# the secure store saved (host passwords, route headers). Signed with a certificate, the identity is the bundle id
# and the certificate, the same for every build: one "Always Allow" per Mac, then no prompt on updates.
#
#   scripts/package-macos.sh [OUT] [--local]   OUT defaults to artifacts/packages/macos-next (macos-local with --local)
#   scripts/package-macos.sh --beta [--beta-build N] [OUT]   Hoorse Beta (see below); OUT defaults to artifacts/packages/macos-beta
#   scripts/package-macos.sh --trustme [--beta-build N] [OUT]   Trustme (UPDATE.md#trustme); OUT defaults to artifacts/packages/macos-trustme
#   scripts/package-macos.sh [--beta|--trustme ...] --no-sign [OUT]    build without signing (a host with no Developer ID)
#   scripts/package-macos.sh --sign-only APP                 sign and verify a built app (the host that holds the Developer ID)
#
# --beta: Hoorse Beta, a second app that runs beside Hoorse: bundle id com.ragokan.hoorse.beta, name and window title
# "Hoorse Beta", URL scheme hoorse-beta, its own data folder (~/Library/Application Support/Hoorse Beta, hence its own settings,
# window state and Keychain names), the same Developer ID and no notarization. Its nsh.json is made from this one by
# scripts/channel.mjs for the length of the build (the file is restored on exit; there is no second manifest to keep). N is the
# beta's number: version 0.1.0 beta 1 is build 101000001 (the default), 101000999 is the release's.
#
# --trustme: Trustme, the household's app: bundle id com.ragokan.trustme.nsh, name and window title "Trustme", URL scheme
# trustme, its own data folder (~/Library/Application Support/Trustme) and Keychain names, and the hoorse-trustme resolve
# condition. Its nsh.json is made by scripts/channel.mjs from nsh.json for the build only, as the beta's is. It carries
# Hoorse's version and build unless --beta-build N puts it on the beta train. Trustme has no bundled hoorse-beta CLI.
#
# A host with no Developer ID builds with --no-sign and the app is signed where the identity is. NSH 0.9 signs the app
# ad hoc without --sign; NSH 0.10 leaves it unsigned (the channel builds below still sign ad hoc themselves), and
# --sign-only adds the Developer ID signature:
#   scripts/package-macos.sh --sign-only "Hoorse Beta.app"
#   scripts/package-macos.sh --sign-only "Trustme.app"
#
# --local (opt-in, for local rebuilds only): package with CARGO_PROFILE_RUNNER_LTO=off,
# CARGO_PROFILE_RUNNER_CODEGEN_UNITS=16 and CARGO_INCREMENTAL=1, which rebuild much faster than the
# default fat LTO over one codegen unit. The result is not the build that gets installed or benchmarked.
#
# It signs with the keychain's one Developer ID Application identity, taken by SHA-1: its
# designated requirement names the team, not the certificate's common name, so a renewed certificate keeps the
# Keychain's "Always Allow" answers and the privacy grants. The app is not notarized: it is installed by copy on the
# user's Macs, never downloaded, so Gatekeeper doesn't assess it. HOORSE_MAC_SIGN_IDENTITY overrides the identity (scripts/mac-sign-identity.mjs).
set -e
cd "$(dirname "$0")/.."
usage() {
  echo "usage: scripts/package-macos.sh [OUT] [--local] [--beta|--trustme [--beta-build N]] [--no-sign]" >&2
  echo "       scripts/package-macos.sh --sign-only APP" >&2
  exit 2
}
out=
local_profile=
channel=
beta_build=1
has_beta_build=
sign=1
sign_only=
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
    --no-sign) sign= ;;
    --sign-only)
      [ $# -ge 2 ] || usage
      sign_only=$2
      shift ;;
    -*) usage ;;
    *)
      [ -z "$out" ] || usage
      out=$1 ;;
  esac
  shift
done
if [ -n "$sign_only" ] && { [ -n "$out" ] || [ -n "$channel" ] || [ -n "$local_profile" ] || [ -z "$sign" ]; }; then usage; fi
if [ -z "$out" ]; then
  if [ -n "$channel" ]; then out=artifacts/packages/macos-$channel
  elif [ -n "$local_profile" ]; then out=artifacts/packages/macos-local
  else out=artifacts/packages/macos-next; fi
fi
if [ -n "$local_profile" ]; then
  # The opt-in local profile (see the header): the generated .nsh/rust workspace keeps its
  # [profile.runner] (fat LTO, one codegen unit); cargo's CARGO_PROFILE_RUNNER_* overrides are the
  # supported way to change it for this build only.
  export CARGO_PROFILE_RUNNER_LTO=off
  export CARGO_PROFILE_RUNNER_CODEGEN_UNITS=16
  export CARGO_INCREMENTAL=1
fi
identity=
if [ -n "$sign" ]; then
  identity=$(bun --no-env-file ../../scripts/mac-sign-identity.mjs) || exit 1
fi
verify_signature() {
  codesign --verify --deep --strict "$1"
  codesign -d -r- "$1" 2>&1 | grep designated
}
sign_app() {
  helper="$1/Contents/MacOS/hoorse-beta"
  if [ -f "$helper" ]; then
    codesign --force --sign "$identity" --identifier com.ragokan.hoorse.daemon.beta \
      --options runtime --timestamp --entitlements ../../scripts/daemon.entitlements.plist "$helper"
  fi
  supervise="$1/Contents/MacOS/mcp-supervise"
  if [ -f "$supervise" ]; then
    codesign --force --sign "$identity" --identifier com.ragokan.hoorse.mcp-supervise.beta \
      --options runtime --timestamp --entitlements ../../scripts/daemon.entitlements.plist "$supervise"
  fi
  launcher="$1/Contents/MacOS/claude-launcher"
  if [ -f "$launcher" ]; then
    codesign --force --sign "$identity" --identifier com.ragokan.hoorse.claude-launcher.beta \
      --options runtime --timestamp --entitlements ../../scripts/daemon.entitlements.plist "$launcher"
  fi
  codesign --force --sign "$identity" --options runtime --timestamp "$1"
}
if [ -n "$sign_only" ]; then
  [ -d "$sign_only" ] || { echo "no app at $sign_only" >&2; exit 1; }
  # The beta helper is signed inside-out by sign_app. Reject other nested bundles.
  if [ -d "$sign_only/Contents/Frameworks" ] || [ -d "$sign_only/Contents/PlugIns" ] || [ -d "$sign_only/Contents/XPCServices" ]; then
    echo "$sign_only has nested code: sign it first, inside-out" >&2
    exit 1
  fi
  # What `nsh package --sign` does: one signature of the app with Hardened Runtime and a secure timestamp, no entitlements.
  sign_app "$sign_only"
  verify_signature "$sign_only"
  exit 0
fi
bun run prepare:protocol
mac_id=com.ragokan.hoorse
if [ -n "$channel" ]; then
  mac_id=$(node scripts/channel.mjs "$channel" --get macosId)
  # The channel's manifest replaces nsh.json for this build only; it is put back on every way out.
  manifest_backup=$(mktemp)
  cp nsh.json "$manifest_backup"
  server_backup=
  restore_manifest() {
    if [ -n "$manifest_backup" ]; then cp "$manifest_backup" nsh.json; rm -f "$manifest_backup"; manifest_backup=; fi
    if [ -n "$server_backup" ]; then cp "$server_backup" src/trustme/connect/server.ts; rm -f "$server_backup"; server_backup=; fi
  }
  trap restore_manifest EXIT
  trap 'exit 129' HUP
  trap 'exit 130' INT
  trap 'exit 143' TERM
  if [ -n "$has_beta_build" ] || [ "$channel" = beta ]; then
    node scripts/channel.mjs "$channel" "$manifest_backup" nsh.json --beta-build "$beta_build"
  else
    node scripts/channel.mjs "$channel" "$manifest_backup" nsh.json
  fi
  if [ "$channel" = trustme ]; then
    # The Trustme server (TRUSTME_SERVER_FILE, kept on the build host) goes into the bundle; the committed file is put back too.
    server_backup=$(mktemp)
    cp src/trustme/connect/server.ts "$server_backup"
    node scripts/channel.mjs trustme --write-server src/trustme/connect/server.ts
  fi
fi
rm -rf "$out"
if [ -n "$identity" ] && [ -z "$channel" ]; then
  nsh package --target macos --id "$mac_id" --sign "$identity" --out "$out"
else
  nsh package --target macos --id "$mac_id" --out "$out"
fi
app=$(ls -d "$out"/*.app | head -1)
node scripts/check-package-fakes.mjs "$app"
node scripts/check-bundled-fonts.mjs "$app"
if [ -n "$channel" ]; then
  # The tile is also an Icon Composer icon of the channel's colour and mark, or macOS's Dark icon style draws the .icns tile black (app-icon.mjs).
  node scripts/app-icon.mjs "$app" "$(node scripts/channel.mjs "$channel" --get iconFill)" "$(node scripts/channel.mjs "$channel" --get iconMark)"
  if [ "$channel" = beta ]; then
    bin_dir=$(cd "$app/Contents/MacOS" && pwd)
    target=darwin-$(node -p 'process.arch')
    version=$(node scripts/channel.mjs beta --get version)
    # Beta ships the Bun 1.5 AOT host binary (hardened); a missing canary must fail loudly here.
    BUN_CANARY=${BUN_CANARY:-$HOME/.bun-canary/bin/bun}
    if [ ! -x "$BUN_CANARY" ]; then
      echo "package-macos: Hoorse Beta needs the Bun 1.5 canary at $BUN_CANARY (missing or not executable); install it there or set BUN_CANARY" >&2
      exit 1
    fi
    echo "package-macos: bun $("$BUN_CANARY" --revision) ($BUN_CANARY)"
    (cd ../.. && PATH="$(dirname "$BUN_CANARY"):$PATH" HOORSE_BETA_BINARY_VERSION="$version" \
      HOORSE_BINARY_OUT_DIR="$bin_dir" \
      "$BUN_CANARY" run build:binaries --ad-hoc --aot --aot-harden=bounds-checks "$target")
    mv "$bin_dir/hoorse-$target" "$bin_dir/hoorse-beta"
    mv "$bin_dir/mcp-supervise-$target" "$bin_dir/mcp-supervise"
    mv "$bin_dir/claude-launcher-$target" "$bin_dir/claude-launcher"
  fi
  if [ -n "$identity" ]; then sign_app "$app"; else codesign --force --sign - "$app"; fi
fi
if [ -n "$identity" ]; then
  verify_signature "$app"
else
  echo "built without a Developer ID signature: $app (sign it with --sign-only where the identity is)"
fi
