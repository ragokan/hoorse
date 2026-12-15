#!/bin/zsh
# Signs an unsigned Trustme iOS .app with the team's wildcard development profile and makes the .ipa.
# Trustme's bundle id shares the team's wildcard profile (TEAM.*), so no separate App ID is needed.
# usage: sign-trustme-ios.sh <unsigned.app> <out.ipa> <out.app> <team> <identity-sha1> <profile.mobileprovision> <ipad-udid>
set -u -o pipefail
SRC=${1:?unsigned app}; OUT_IPA=${2:?out ipa}; OUT_APP=${3:?out app}; TEAM=${4:?team}; IDENT=${5:?identity}; PROFILE=${6:?profile}; IPAD=${7:?ipad udid}
ID=com.ragokan.trustme.nsh
die() { print -r -- "sign-trustme-ios: $*" >&2; exit 1; }
[ -d "$SRC" ] || die "no unsigned app at $SRC"
[ -s "$PROFILE" ] || die "no provisioning profile at $PROFILE"
tmp=$(mktemp -d) || exit 1
trap 'rm -rf "$tmp"' EXIT
rm -rf "$OUT_APP" "$OUT_IPA"
mkdir -p "${OUT_APP:h}" "${OUT_IPA:h}"
ditto "$SRC" "$OUT_APP" || die "copy"
[ ! -d "$OUT_APP/PlugIns" ] || die "the iOS app has extensions: sign them first"
security cms -D -i "$PROFILE" > "$tmp/p.plist" || die "cannot read $PROFILE"
exp=$(date -j -u -f '%Y-%m-%dT%H:%M:%SZ' "$(plutil -extract ExpirationDate raw -o - "$tmp/p.plist")" +%s) || die "profile has no expiry"
[ "$exp" -gt "$(date +%s)" ] || die "the profile has expired"
plutil -extract ProvisionedDevices json -o - "$tmp/p.plist" 2>/dev/null | grep -q "$IPAD" || die "the profile does not list the iPad"
i=0; ok=
while plutil -extract "DeveloperCertificates.$i" raw -o - "$tmp/p.plist" > "$tmp/c.b64" 2>/dev/null; do
  sha=$(base64 -D < "$tmp/c.b64" | openssl x509 -inform DER -noout -fingerprint -sha1 | sed 's/.*=//; s/://g')
  [ "$sha" = "$IDENT" ] && ok=1
  i=$((i + 1))
done
[ -n "$ok" ] || die "the profile does not list identity $IDENT"
cp "$PROFILE" "$OUT_APP/embedded.mobileprovision" || die "embed profile"
ents="$tmp/app.entitlements"
plutil -extract Entitlements xml1 -o "$ents" "$tmp/p.plist" || die "profile entitlements"
plutil -replace application-identifier -string "$TEAM.$ID" "$ents" || die "entitlements application-identifier"
plutil -replace keychain-access-groups -json "[\"$TEAM.$ID\"]" "$ents" || die "entitlements keychain groups"
codesign --force --sign "$IDENT" --entitlements "$ents" "$OUT_APP" || die "codesign app"
codesign --verify --deep --strict "$OUT_APP" || die "codesign verify"
[ "$(codesign -d --entitlements - --xml "$OUT_APP" 2>/dev/null | plutil -extract application-identifier raw -o - - 2>/dev/null)" = "$TEAM.$ID" ] || die "signed application-identifier is not $TEAM.$ID"
rm -rf "$tmp/ipa" && mkdir -p "$tmp/ipa/Payload" && ditto "$OUT_APP" "$tmp/ipa/Payload/Trustme.app" || die "stage ipa"
(cd "$tmp/ipa" && zip -qry -X "$OUT_IPA" Payload) || die "zip ipa"
print -r -- "signed Trustme iOS: $OUT_IPA ($(stat -f %z "$OUT_IPA") bytes)"
