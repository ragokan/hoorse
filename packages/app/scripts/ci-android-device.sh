#!/bin/sh
# Runs the Android device tests on the GitHub-hosted Linux emulator (the CI android-device job).
# The emulator is already booted and adb reaches it. ws-backpressure.device.test.ts dials two
# loopback fixture servers on the host through adb reverse; start them and forward their ports,
# as scripts/ws-backpressure.sh does on a local Mac.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
cd "$here/.."
adb=${ADB:-$(command -v adb 2>/dev/null || echo "$HOME/Library/Android/sdk/platform-tools/adb")}
device=${ANDROID_SERIAL:-emulator-5554}
mkdir -p artifacts/mobile/android
logs=$(mktemp -d "${TMPDIR:-/tmp}/hoorse-ci-android.XXXXXX")
slow_pid= echo_pid=
slow_forward= echo_forward=
cleanup() {
  if [ -n "$slow_forward" ]; then "$adb" -s "$device" reverse --remove tcp:18788 >/dev/null 2>&1 || true; fi
  if [ -n "$echo_forward" ]; then "$adb" -s "$device" reverse --remove tcp:18789 >/dev/null 2>&1 || true; fi
  for pid in $slow_pid $echo_pid; do
    kill "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
  done
  rm -f "$logs/slow.log" "$logs/echo.log"
  rmdir "$logs" 2>/dev/null || true
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

node "$here/slow-consumer-ws.mjs" 18788 256 > "$logs/slow.log" 2>&1 &
slow_pid=$!
bun "$here/echo-ws.ts" 18789 > "$logs/echo.log" 2>&1 &
echo_pid=$!

attempt=0
until grep -q '^slow consumer on ' "$logs/slow.log" && grep -q '^echo on ' "$logs/echo.log"; do
  if ! kill -0 "$slow_pid" "$echo_pid" 2>/dev/null || [ "$attempt" -ge 50 ]; then
    cat "$logs/slow.log" "$logs/echo.log" >&2
    exit 1
  fi
  attempt=$((attempt + 1))
  sleep 0.1
done

"$adb" -s "$device" reverse --no-rebind tcp:18788 tcp:18788
slow_forward=1
"$adb" -s "$device" reverse --no-rebind tcp:18789 tcp:18789
echo_forward=1

for test in \
  src/core/cache/tail-storage.device.test.ts \
  src/core/hosts/ws-backpressure.device.test.ts \
  src/features/composer/draft-image.device.test.ts \
  src/features/composer/draft-restart.device.test.ts
do
  nsh test --target android --device "$device" "$test"
done
