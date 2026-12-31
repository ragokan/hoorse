#!/bin/sh
# Runs the Android WebSocket backpressure probe with its two loopback-only test servers.
# Run on the host of the booted test emulator, under the Android runner lock.
#   scripts/ws-backpressure.sh
set -eu
here=$(cd "$(dirname "$0")" && pwd)
adb="$HOME/Library/Android/sdk/platform-tools/adb"
device=emulator-5554
test "$("$adb" -s "$device" get-state)" = device

. "$here/ws-fixture-servers.sh"
"$here/device-test.sh" android src/core/hosts/ws-backpressure.device.test.ts
