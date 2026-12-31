#!/bin/zsh
# Aligns and signs an unsigned Trustme APK with the release key; v2+v3 only, like Hoorse's release APK.
# usage: sign-android.sh <unsigned.apk> <out.apk> <keystore> <key-alias> <password-file> <build-tools-dir> <cert-sha256>
# <cert-sha256> is the certificate of the installed app: Android refuses an update signed by another.
set -u -o pipefail
IN=${1:?unsigned apk}; OUT=${2:?out apk}; KS=${3:?keystore}; ALIAS=${4:?key alias}; PASS=${5:?password file}; BT=${6:?build-tools}
CERT=${7:?certificate SHA-256}
die() { print -r -- "sign-android: $*" >&2; exit 1; }
[ -s "$IN" ] || die "no $IN"
[ -s "$KS" ] || die "no keystore $KS"
[ -s "$PASS" ] || die "no keystore password file"
[ -x "$BT/zipalign" ] && [ -x "$BT/apksigner" ] || die "no zipalign/apksigner in $BT"
tmp=$(mktemp -d) || exit 1
trap 'rm -rf "$tmp"' EXIT
cp "$IN" "$tmp/in.apk"
if ! "$BT/zipalign" -c -P 16 4 "$tmp/in.apk" >/dev/null 2>&1; then
  "$BT/zipalign" -f -P 16 4 "$tmp/in.apk" "$tmp/aligned.apk" || die "zipalign"
  mv "$tmp/aligned.apk" "$tmp/in.apk"
fi
mkdir -p "${OUT:h}"
rm -f "$OUT" "$OUT.idsig"
"$BT/apksigner" sign --ks "$KS" --ks-key-alias "$ALIAS" --ks-pass "file:$PASS" \
  --v1-signing-enabled false --v2-signing-enabled true --v3-signing-enabled true --v4-signing-enabled false \
  --out "$OUT" "$tmp/in.apk" || die "apksigner sign"
"$BT/zipalign" -c -P 16 4 "$OUT" || die "zipalign check"
certs=$("$BT/apksigner" verify -v --print-certs "$OUT") || die "apksigner verify"
print -r -- "$certs" | grep -E "^Verif|signers|SHA-256"
# One digest, however many lines name it: build-tools 37 prints one per signature scheme.
signer=$(print -r -- "$certs" | grep -v '^Source Stamp' | sed -n 's/.*certificate SHA-256 digest: *//p' | sort -u)
[[ -n $signer && $signer == ${${CERT//:/}:l} ]] || { rm -f "$OUT"; die "not signed by $CERT but by ${signer:-nobody}"; }
print -r -- "signed Trustme APK: $OUT"
