#!/bin/sh
# Runs the Android device tests on the GitHub-hosted Linux emulator (the CI android-device job).
# The emulator is already booted and adb reaches it. ws-backpressure.device.test.ts needs the fixture
# servers of ws-fixture-servers.sh.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
cd "$here/.."
adb=${ADB:-$(command -v adb 2>/dev/null || echo "$HOME/Library/Android/sdk/platform-tools/adb")}
device=${ANDROID_SERIAL:-emulator-5554}
mkdir -p artifacts/mobile/android
. "$here/ws-fixture-servers.sh"

for test in \
  src/core/cache/tail-storage.device.test.ts \
  src/core/hosts/ws-backpressure.device.test.ts \
  src/features/composer/draft-restart.device.test.ts \
  src/core/model/image-convert.device.test.ts
do
  nsh test --target android --device "$device" "$test"
done
