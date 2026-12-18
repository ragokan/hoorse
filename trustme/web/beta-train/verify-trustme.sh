#!/bin/zsh
# Verifies the Trustme package built by the Trustme train (read-only): Trustme.app.zip (Developer ID Mac),
# Trustme.ipa (Apple Development, wildcard team profile) and Trustme-<n>-android.apk (release keystore).
# usage: verify-trustme.sh <final dir> <label>   (label: the beta number N, or "stable"; files in the dir:
#        Trustme.app.zip, Trustme-<label>.ipa, Trustme-<label>-android.apk)
# env: TRUSTME_VERSION and TRUSTME_BUILD (the expected version and build code),
#      TRUSTME_TEAM and TRUSTME_IPAD_UDID (for the team / profile checks), TRUSTME_ANDROID_CERT (expected signer
#      SHA-256, lowercase hex, optional), TRUSTME_REPO (the checkout holding packages/app with app-icon.mjs and
#      check-package-fakes.mjs), TRUSTME_BUILD_TOOLS (optional Android build-tools dir).
set -u -o pipefail
DIR=${1:?final dir}; LABEL=${2:?label}
VERSION=${TRUSTME_VERSION:?TRUSTME_VERSION}; BUILD=${TRUSTME_BUILD:?TRUSTME_BUILD}
TEAM=${TRUSTME_TEAM:-}; IPAD=${TRUSTME_IPAD_UDID:-}
REPO=${TRUSTME_REPO:-}
ID=com.ragokan.trustme.nsh
APP_ID=com.ragokan.trustme.nsh
bad=0
ok() { print -r -- "ok   $*"; }
fail() { print -r -- "FAIL $*"; bad=1; }
chk() { if [ "$2" = "$3" ]; then ok "$1 = $2"; else fail "$1: got '$2', want '$3'"; fi; }
die() { fail "$*"; print -r -- "== result: FAIL"; exit 1; }
print -r -- "== Trustme package verification $(date '+%F %T %z') $DIR (build $BUILD / $VERSION)"
[ -d "$DIR" ] || die "no package dir $DIR"
sha_of() { shasum -a 256 "$1" | awk '{print $1}'; }
ZIP="$DIR/Trustme.app.zip"; IPA="$DIR/Trustme-$LABEL.ipa"; APK="$DIR/Trustme-$LABEL-android.apk"
for f in "$ZIP" "$IPA" "$APK"; do [ -s "$f" ] || die "missing $(basename "$f")"; done
if [ -s "$DIR/SHA256SUMS" ]; then (cd "$DIR" && shasum -a 256 -c SHA256SUMS >/dev/null) && ok "SHA256SUMS" || fail "SHA256SUMS mismatch"; else fail "no SHA256SUMS"; fi
T=$(mktemp -d "${TMPDIR:-/tmp}/trustme-verify.XXXXXX") || exit 1
trap 'rm -rf "$T"' EXIT

# ---- Mac app
d="$T/mac"; mkdir -p "$d"; ditto -x -k "$ZIP" "$d" || die "unzip Mac app"
APP="$d/Trustme.app"; P="$APP/Contents/Info.plist"
[ -d "$APP" ] || die "zip has no Trustme.app"
chk mac.id "$(plutil -extract CFBundleIdentifier raw -o - "$P")" "$ID"
chk mac.name "$(plutil -extract CFBundleName raw -o - "$P")" "Trustme"
chk mac.version "$(plutil -extract CFBundleShortVersionString raw -o - "$P")" "$VERSION"
chk mac.build "$(plutil -extract CFBundleVersion raw -o - "$P")" "$BUILD"
chk mac.scheme "$(plutil -extract CFBundleURLTypes.0.CFBundleURLSchemes.0 raw -o - "$P")" "trustme"
[ ! -e "$APP/Contents/MacOS/hoorse-beta" ] && ok "mac: no bundled hoorse-beta helper" || fail "mac: bundled hoorse-beta helper present"
codesign --verify --deep --strict "$APP" >/dev/null 2>&1 && ok "mac: strict codesign verify (deep)" || fail "mac: strict codesign"
dv=$(codesign -dvvv "$APP" 2>&1)
print -r -- "$dv" | grep -Eq '^Authority=Developer ID Application: ' && ok "mac: Developer ID Application authority" || fail "mac: Developer ID authority"
[ -n "$TEAM" ] && { print -r -- "$dv" | grep -Eq "^TeamIdentifier=$TEAM$" && ok "mac: team $TEAM" || fail "mac: team identifier"; } || print -r -- "info mac: TRUSTME_TEAM unset, team not checked"
print -r -- "$dv" | grep -Eq '^Timestamp=' && ok "mac: secure timestamp" || fail "mac: timestamp"
print -r -- "$dv" | grep -Eq 'flags=0x10000\(runtime\)' && ok "mac: hardened runtime" || fail "mac: hardened runtime"
if [ -n "$REPO" ] && [ -f "$REPO/packages/app/scripts/app-icon.mjs" ]; then
  (cd "$REPO/packages/app" && node scripts/app-icon.mjs --check "$APP") >/dev/null 2>&1 && ok "mac: app-icon.mjs --check (Dark-style icon)" || fail "mac: app-icon.mjs --check"
  (cd "$REPO/packages/app" && node scripts/check-package-fakes.mjs "$APP") >/dev/null 2>&1 && ok "mac: no test fakes" || fail "mac: check-package-fakes.mjs"
fi

# ---- iOS app
d="$T/ios"; mkdir -p "$d"; ditto -x -k "$IPA" "$d" || die "unzip IPA"
IAPP=$(ls -d "$d"/Payload/*.app | head -n 1); IP="$IAPP/Info.plist"
[ -d "$IAPP" ] || die "ipa has no Payload app"
chk ios.id "$(plutil -extract CFBundleIdentifier raw -o - "$IP")" "$ID"
chk ios.name "$(plutil -extract CFBundleDisplayName raw -o - "$IP" 2>/dev/null || plutil -extract CFBundleName raw -o - "$IP")" "Trustme"
chk ios.version "$(plutil -extract CFBundleShortVersionString raw -o - "$IP")" "$VERSION"
chk ios.build "$(plutil -extract CFBundleVersion raw -o - "$IP")" "$BUILD"
chk ios.scheme "$(plutil -extract CFBundleURLTypes.0.CFBundleURLSchemes.0 raw -o - "$IP")" "trustme"
codesign --verify --deep --strict "$IAPP" >/dev/null 2>&1 && ok "ios: strict codesign verify (deep)" || fail "ios: strict codesign"
dv=$(codesign -dvvv "$IAPP" 2>&1)
[ -n "$TEAM" ] && { print -r -- "$dv" | grep -Eq "^TeamIdentifier=$TEAM$" && ok "ios: team $TEAM" || fail "ios: team identifier"; } || print -r -- "info ios: TRUSTME_TEAM unset, team not checked"
print -r -- "$dv" | grep -Eq '^Authority=Apple Development: ' && ok "ios: Apple Development identity" || fail "ios: identity"
prof="$IAPP/embedded.mobileprovision"; [ -s "$prof" ] && ok "ios: embedded.mobileprovision" || fail "ios: no profile"
ent=$(codesign -d --entitlements - --xml "$IAPP" 2>/dev/null)
chk ios.application-identifier "$(print -r -- "$ent" | plutil -extract application-identifier raw -o - - 2>/dev/null)" "$TEAM.$APP_ID"
want_kg="[\"$TEAM.$APP_ID\"]"
chk ios.keychain-access-groups "$(print -r -- "$ent" | plutil -extract keychain-access-groups json -o - - 2>/dev/null)" "$want_kg"
[ ! -d "$IAPP/PlugIns" ] && ok "ios: no PlugIns" || fail "ios: PlugIns present"
if [ -n "$IPAD" ]; then
  security cms -D -i "$prof" 2>/dev/null | plutil -extract ProvisionedDevices json -o - - 2>/dev/null | grep -q "$IPAD" && ok "ios: profile lists the iPad" || fail "ios: profile does not list the iPad"
fi
if [ -n "$REPO" ] && [ -f "$REPO/packages/app/scripts/app-icon.mjs" ]; then
  (cd "$REPO/packages/app" && node scripts/app-icon.mjs --check "$IAPP") >/dev/null 2>&1 && ok "ios: app-icon.mjs --check (Dark-style icon)" || fail "ios: app-icon.mjs --check"
  (cd "$REPO/packages/app" && node scripts/check-package-fakes.mjs "$IAPP") >/dev/null 2>&1 && ok "ios: no test fakes" || fail "ios: check-package-fakes.mjs"
fi

# ---- Android APK
BT=${TRUSTME_BUILD_TOOLS:-$(ls -d "$HOME/Library/Android/sdk/build-tools"/*/ 2>/dev/null | sort -V | tail -n 1)}; BT=${BT%/}
if [ -n "$BT" ] && [ -x "$BT/aapt2" ]; then
  B=$("$BT/aapt2" dump badging "$APK" 2>/dev/null)
  chk apk.package "$(print -r -- "$B" | sed -n "s/^package: name='\([^']*\)'.*/\1/p")" "$ID"
  chk apk.versionCode "$(print -r -- "$B" | sed -n "s/.* versionCode='\([^']*\)'.*/\1/p")" "$BUILD"
  chk apk.versionName "$(print -r -- "$B" | sed -n "s/.* versionName='\([^']*\)'.*/\1/p")" "$VERSION"
  chk apk.label "$(print -r -- "$B" | sed -n "s/^application-label:'\(.*\)'$/\1/p")" "Trustme"
  "$BT/zipalign" -c -P 16 4 "$APK" && ok "apk: 16 KB aligned" || fail "apk: alignment"
  [ "$(unzip -l "$APK" | grep -ci 'google-services')" = 0 ] && ok "apk: no google-services resource file" || fail "apk: google-services file in APK"
  got=$("$BT/apksigner" verify --print-certs "$APK" 2>&1 | sed -n -E 's/^(V[0-9.]+ )?Signer( #1)?:? certificate SHA-256 digest: //p' | head -n 1 | tr -d ':' | tr 'A-F' 'a-f')
  [ -n "$got" ] && ok "apk: signer SHA-256 $got" || fail "apk: no signer"
  if [ -n "${TRUSTME_ANDROID_CERT:-}" ]; then chk apk.signer.expected "$got" "${TRUSTME_ANDROID_CERT:l}"; fi
  V=$("$BT/apksigner" verify --verbose "$APK" 2>&1)
  print -r -- "$V" | grep -q 'Verified using v2 scheme (APK Signature Scheme v2): true' && ok "apk: v2" || fail "apk: v2"
  print -r -- "$V" | grep -q 'Verified using v3 scheme (APK Signature Scheme v3): true' && ok "apk: v3" || fail "apk: v3"
  if [ -n "$REPO" ] && [ -f "$REPO/packages/app/scripts/check-package-fakes.mjs" ]; then
    (cd "$REPO/packages/app" && node scripts/check-package-fakes.mjs "$APK") >/dev/null 2>&1 && ok "apk: no test fakes" || fail "apk: check-package-fakes.mjs"
  fi
  # The channel's notification resources in the APK: Trustme's AAR defines notification_icon / notification_icon_color
  # (same names as Hoorse's, which it wins over), so the colour value tells them apart; the manifest meta-data must name them
  # (aapt2 dump resources gives their ids and values; xmltree gives the meta-data resource ids).
  RES=$("$BT/aapt2" dump resources "$APK" 2>/dev/null)
  TREE=$("$BT/aapt2" dump xmltree "$APK" --file AndroidManifest.xml 2>/dev/null)
  icon_id=$(print -r -- "$RES" | awk '/drawable\/notification_icon$/ {print $2; exit}')
  color_id=$(print -r -- "$RES" | awk '/color\/notification_icon_color$/ {print $2; exit}')
  color_val=$(print -r -- "$RES" | awk '/color\/notification_icon_color$/ {getline; print $2; exit}')
  [ -n "$icon_id" ] && ok "apk: drawable notification_icon ($icon_id)" || fail "apk: no drawable/notification_icon resource"
  [ -n "$color_id" ] && ok "apk: color notification_icon_color ($color_id)" || fail "apk: no color/notification_icon_color resource"
  chk apk.notification_color "$color_val" "#ff1a73e8"
  print -r -- "$TREE" | grep -q 'default_notification_icon' && [ -n "$icon_id" ] && print -r -- "$TREE" | grep -qi "@$icon_id" && ok "apk: manifest default_notification_icon -> $icon_id" || fail "apk: manifest default_notification_icon is not Trustme's drawable"
  print -r -- "$TREE" | grep -q 'default_notification_color' && [ -n "$color_id" ] && print -r -- "$TREE" | grep -qi "@$color_id" && ok "apk: manifest default_notification_color -> $color_id" || fail "apk: manifest default_notification_color is not Trustme's colour"
else
  print -r -- "info apk: no Android build-tools on $(hostname -s), APK identity not checked here"
  [ -n "${TRUSTME_ANDROID_CERT:-}" ] || fail "apk: no build-tools and no expected cert"
fi
print -r -- "== result: $([ "$bad" = 0 ] && print -r -- PASS || print -r -- FAIL)"
exit "$bad"


