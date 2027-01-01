# Sourced by ws-backpressure.sh and device-set-android.sh: starts the two loopback WebSocket fixture servers
# (hosts/ws-backpressure.device.test.ts dials them), forwards their ports to "$device" through adb reverse, and stops
# servers and forwards when the script exits. Needs $here, $adb and $device.
logs=$(mktemp -d "${TMPDIR:-/tmp}/hoorse-ws-probe.XXXXXX")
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