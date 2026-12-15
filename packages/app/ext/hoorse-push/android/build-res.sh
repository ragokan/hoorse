#!/bin/sh
# Builds android/libs/hoorse-push-res.aar: the notification resources of both channels:
#   notification_icon / notification_icon_color               Hoorse and Hoorse Beta: ./assets/images/notification-icon.png, #20744A
#   trustme_notification_icon / trustme_notification_icon_color  Trustme: assets/images/trustme/notification-icon.png, #1A73E8
# Cargo.toml names the chosen pair through the app's nsh.json android.manifestPlaceholders (push_icon, push_icon_color);
# scripts/channel.mjs selects Trustme's in its manifest. FCM's background display reads those meta-data values, and
# HoorsePush.java reads them for foreground notifications too.
set -e
here=$(cd "$(dirname "$0")" && pwd)
icon="$here/../../../assets/images/notification-icon.png"
trustme_icon="$here/../../../assets/images/trustme/notification-icon.png"
for f in "$icon" "$trustme_icon"; do [ -f "$f" ] || { echo "missing $f" >&2; exit 1; }; done
if [ -z "$JAVA_HOME" ] && [ -d "$HOME/Library/Java/JavaVirtualMachines" ]; then
  JAVA_HOME=$(ls -d "$HOME"/Library/Java/JavaVirtualMachines/*/Contents/Home 2>/dev/null | tail -1)
fi
jar=${JAVA_HOME:+$JAVA_HOME/bin/}jar
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/aar/res/drawable-xxxhdpi" "$work/aar/res/values" "$work/empty" "$here/libs"
cp "$icon" "$work/aar/res/drawable-xxxhdpi/notification_icon.png"
cp "$trustme_icon" "$work/aar/res/drawable-xxxhdpi/trustme_notification_icon.png"
cat > "$work/aar/res/values/values.xml" <<'EOF'
<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="notification_icon_color">#20744A</color>
    <color name="trustme_notification_icon_color">#1A73E8</color>
</resources>
EOF
cat > "$work/aar/AndroidManifest.xml" <<'EOF'
<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="com.ragokan.hoorse.push.res">
    <uses-sdk android:minSdkVersion="26" />
</manifest>
EOF
printf 'int color notification_icon_color 0x7f010000\nint color trustme_notification_icon_color 0x7f010001\nint drawable notification_icon 0x7f020000\nint drawable trustme_notification_icon 0x7f020001\n' > "$work/aar/R.txt"
"$jar" --create --file "$work/aar/classes.jar" --date=2000-01-01T00:00:00Z -C "$work/empty" .
rm -f "$here/libs/hoorse-push-res.aar"
(cd "$work/aar" && zip -q -X -r "$here/libs/hoorse-push-res.aar" AndroidManifest.xml R.txt classes.jar res)
echo "wrote $here/libs/hoorse-push-res.aar"
