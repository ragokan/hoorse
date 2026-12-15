#!/bin/sh
# Builds the notification resources of the two channels, each an AAR defining the same names:
#   android/libs/hoorse-push-res.aar    Hoorse and Hoorse Beta: assets/images/notification-icon.png, #20744A
#   android/libs/trustme-push-res.aar   Trustme: assets/images/trustme/notification-icon.png, #1A73E8
# Both define drawable notification_icon and color notification_icon_color, the resources Cargo.toml's FCM meta-data names.
# Hoorse's AAR is one of this crate's libraries; Trustme's is listed in its channel manifest (scripts/channel.mjs), where an
# app's library wins over a crate's for a resource of one name (NSH, packaging: Java code). FCM's background display reads the
# meta-data values, and HoorsePush.java reads them for foreground notifications too.
set -e
here=$(cd "$(dirname "$0")" && pwd)
assets="$here/../../../assets/images"
for f in "$assets/notification-icon.png" "$assets/trustme/notification-icon.png"; do [ -f "$f" ] || { echo "missing $f" >&2; exit 1; }; done
if [ -z "$JAVA_HOME" ] && [ -d "$HOME/Library/Java/JavaVirtualMachines" ]; then
  JAVA_HOME=$(ls -d "$HOME"/Library/Java/JavaVirtualMachines/*/Contents/Home 2>/dev/null | tail -1)
fi
jar=${JAVA_HOME:+$JAVA_HOME/bin/}jar
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/empty" "$here/libs"

# build <aar name> <package> <icon png> <color>
build() {
  dir="$work/$1"
  mkdir -p "$dir/res/drawable-xxxhdpi" "$dir/res/values"
  cp "$3" "$dir/res/drawable-xxxhdpi/notification_icon.png"
  cat > "$dir/res/values/values.xml" <<EOF
<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="notification_icon_color">$4</color>
</resources>
EOF
  cat > "$dir/AndroidManifest.xml" <<EOF
<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="$2">
    <uses-sdk android:minSdkVersion="26" />
</manifest>
EOF
  printf 'int color notification_icon_color 0x7f010000\nint drawable notification_icon 0x7f020000\n' > "$dir/R.txt"
  "$jar" --create --file "$dir/classes.jar" --date=2000-01-01T00:00:00Z -C "$work/empty" .
  rm -f "$here/libs/$1.aar"
  (cd "$dir" && zip -q -X -r "$here/libs/$1.aar" AndroidManifest.xml R.txt classes.jar res)
  echo "wrote $here/libs/$1.aar"
}

build hoorse-push-res com.ragokan.hoorse.push.res "$assets/notification-icon.png" '#20744A'
build trustme-push-res com.ragokan.trustme.push.res "$assets/trustme/notification-icon.png" '#1A73E8'
