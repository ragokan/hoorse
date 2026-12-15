#!/bin/sh
# Builds android/libs/hoorse-push-res.aar: the notification resources
# (icon ./assets/images/notification-icon.png as drawable notification_icon, color #20744A as
# notification_icon_color), which FCM's own display of a notification message in the background
# (com.google.firebase.messaging.default_notification_icon / _color in Cargo.toml) and HoorsePush.java use.
set -e
here=$(cd "$(dirname "$0")" && pwd)
icon="$here/../../../assets/images/notification-icon.png"
[ -f "$icon" ] || { echo "missing $icon" >&2; exit 1; }
if [ -z "$JAVA_HOME" ] && [ -d "$HOME/Library/Java/JavaVirtualMachines" ]; then
  JAVA_HOME=$(ls -d "$HOME"/Library/Java/JavaVirtualMachines/*/Contents/Home 2>/dev/null | tail -1)
fi
jar=${JAVA_HOME:+$JAVA_HOME/bin/}jar
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/aar/res/drawable-xxxhdpi" "$work/aar/res/values" "$work/empty" "$here/libs"
cp "$icon" "$work/aar/res/drawable-xxxhdpi/notification_icon.png"
cat > "$work/aar/res/values/values.xml" <<'EOF'
<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="notification_icon_color">#20744A</color>
</resources>
EOF
cat > "$work/aar/AndroidManifest.xml" <<'EOF'
<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="com.ragokan.hoorse.push.res">
    <uses-sdk android:minSdkVersion="26" />
</manifest>
EOF
printf 'int color notification_icon_color 0x7f010000\nint drawable notification_icon 0x7f020000\n' > "$work/aar/R.txt"
"$jar" --create --file "$work/aar/classes.jar" --date=2000-01-01T00:00:00Z -C "$work/empty" .
rm -f "$here/libs/hoorse-push-res.aar"
(cd "$work/aar" && zip -q -X -r "$here/libs/hoorse-push-res.aar" AndroidManifest.xml R.txt classes.jar res)
echo "wrote $here/libs/hoorse-push-res.aar"
