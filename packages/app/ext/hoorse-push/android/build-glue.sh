#!/bin/sh
# Builds android/libs/hoorse-push-glue.jar from android/java against the platform's android.jar and the
# vendored Firebase classes (android/maven, from `nsh-native-deps android --crate add`). Run it after a
# change to the Java sources or to the vendored Firebase version.
set -e
here=$(cd "$(dirname "$0")" && pwd)
sdk=${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}}
platform=${HOORSE_PUSH_PLATFORM:-android-35}
android_jar="$sdk/platforms/$platform/android.jar"
[ -f "$android_jar" ] || { echo "missing $android_jar (sdkmanager \"platforms;$platform\")" >&2; exit 1; }
if [ -z "$JAVA_HOME" ] && [ -d "$HOME/Library/Java/JavaVirtualMachines" ]; then
  JAVA_HOME=$(ls -d "$HOME"/Library/Java/JavaVirtualMachines/*/Contents/Home 2>/dev/null | tail -1)
fi
javac=${JAVA_HOME:+$JAVA_HOME/bin/}javac
jar=${JAVA_HOME:+$JAVA_HOME/bin/}jar

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
classpath="$android_jar"
for aar in "$here"/maven/com.google.firebase/firebase-messaging-*.aar \
           "$here"/maven/com.google.firebase/firebase-common-*.aar \
           "$here"/maven/com.google.android.gms/play-services-tasks-*.aar \
           "$here"/maven/com.google.android.gms/play-services-basement-*.aar; do
  name=$(basename "$aar" .aar)
  mkdir -p "$work/$name"
  unzip -q -o "$aar" classes.jar -d "$work/$name"
  classpath="$classpath:$work/$name/classes.jar"
done
mkdir -p "$work/classes" "$here/libs"
"$javac" --release 11 -nowarn -classpath "$classpath" -d "$work/classes" $(find "$here/java" -name '*.java')
"$jar" --create --file "$here/libs/hoorse-push-glue.jar" --date=2000-01-01T00:00:00Z -C "$work/classes" .
echo "wrote $here/libs/hoorse-push-glue.jar"
