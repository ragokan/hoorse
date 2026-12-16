#!/bin/sh
# Runs one test file on the headless iPad simulator, the headless Android emulator or a physical phone, one run at a time
# across every agent (a lock per device). No window opens on the Mac's screen. See docs/mobile.md.
# It runs in a mirror checkout per device (scripts/mirror.sh), so its build never clobbers the main tree's;
# artifacts/ is copied back afterwards.
#
#   scripts/device-test.sh ios <test-file> [nsh test args...]
#   scripts/device-test.sh android <test-file> [nsh test args...]
#   scripts/device-test.sh phone <test-file> [nsh test args...]   (HOORSE_PHONE_ADB and HOORSE_PHONE_WINDOW_END required)
#
# Physical-device ids stay out of this repo: set HOORSE_PHONE_ADB (the phone's adb service name,
# adb-<serial>-<id>._adb-tls-connect._tcp) and HOORSE_PHONE_WINDOW_END (the epoch second the window you grant ends)
# in the environment or in ~/.config/hoorse/devices.env.
# ios resolves the available simulator named "Hoorse NSH iPad" on the host it runs on, through rb.sh.
# The phone runs only inside that window. A physical iPad is only for signed installs (package-mobile.sh).
set -e
root=$(cd "$(dirname "$0")/.." && pwd)
. "$root/scripts/mirror.sh"
if [ -f "$HOME/.config/hoorse/devices.env" ]; then . "$HOME/.config/hoorse/devices.env"; fi
target=$1
[ $# -ge 2 ] && shift || { echo "usage: $0 ios|android|phone <test file> [nsh test args...]" >&2; exit 2; }
sdk="$HOME/Library/Android/sdk"
ios_name="Hoorse NSH iPad"
nsh_host="com.longbridge.nsh.host" # the NSH test host every Android run installs
case "$target" in
  ios)
    # The iPad simulator lives on the host this runs on: resolve it by exact name, available only (mirror.sh).
    device=$(ios_simulator_udid "$ios_name") || device=
    [ -n "$device" ] || {
      echo "error: no available iOS simulator named \"$ios_name\" on $(hostname -s). Create it with:" >&2
      echo "  xcrun simctl create \"$ios_name\" com.apple.CoreSimulator.SimDeviceType.iPad-Pro-11-inch-M5-12GB com.apple.CoreSimulator.SimRuntime.iOS-27-2" >&2
      exit 4
    }
    ;;
  android) device=emulator-5554 ;;                    # AVD "hoorse-nsh-phone"
  phone)
    [ -n "${HOORSE_PHONE_ADB:-}" ] || { echo "HOORSE_PHONE_ADB is not set: add the phone's adb service name (adb-<serial>-<id>._adb-tls-connect._tcp) to the environment or ~/.config/hoorse/devices.env" >&2; exit 2; }
    [ -n "${HOORSE_PHONE_WINDOW_END:-}" ] || { echo "HOORSE_PHONE_WINDOW_END is not set: the phone is used only inside a window you grant; set its end (epoch seconds) in the environment or ~/.config/hoorse/devices.env" >&2; exit 2; }
    # The physical phone: only inside the window HOORSE_PHONE_WINDOW_END sets.
    [ "$(date +%s)" -lt "$HOORSE_PHONE_WINDOW_END" ] || { echo "the phone window has ended ($(date -r "$HOORSE_PHONE_WINDOW_END" +%H:%M)); use android (the emulator)" >&2; exit 3; }
    device=$HOORSE_PHONE_ADB ;;
  *) echo "usage: $0 ios|android|phone <test file> [nsh test args...]" >&2; exit 2 ;;
esac
nsh_target=$target
[ "$target" = phone ] && nsh_target=android

lock="${TMPDIR:-/tmp}/hoorse-nsh-device-$target.lock"
mirror_lock "$lock"
trap 'rm -rf "$lock"' EXIT INT TERM

if [ "$target" = ios ]; then
  # Boots it headless if it is shut down (simctl never opens Simulator.app).
  xcrun simctl bootstatus "$device" -b > /dev/null
elif [ "$target" = android ]; then
  if ! "$sdk/platform-tools/adb" -s "$device" get-state > /dev/null 2>&1; then
    nohup "$sdk/emulator/emulator" -avd hoorse-nsh-phone -no-window -no-audio -no-boot-anim -no-snapshot-save \
      -gpu swiftshader_indirect > "${TMPDIR:-/tmp}/hoorse-nsh-emulator.log" 2>&1 &
    "$sdk/platform-tools/adb" -s "$device" wait-for-device
  fi
  until [ "$("$sdk/platform-tools/adb" -s "$device" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ]; do
    sleep 2
  done
fi

test_file=$(mirror_path "$1")
shift
mirror_sync "device-$target"
# dev/mobile.screens.test.tsx saves to artifacts/mobile/<platform>/; a test cannot create folders.
mkdir -p "$mirror/artifacts/mobile/$target" "$mirror/artifacts/mobile/$nsh_target"
# The NSH test host is installed on every Android run. A host another run installed with its own debug key cannot be
# updated in place (INSTALL_FAILED_UPDATE_INCOMPATIBLE): uninstall that host from this device, then run once more.
log=$(mktemp "${TMPDIR:-/tmp}/hoorse-nsh-test.XXXXXX")
run_test() {
  rc="$log.rc"
  rm -f "$rc"
  { (cd "$mirror" && nsh test --target "$nsh_target" --device "$device" "$test_file" "$@") 2>&1 || echo $? > "$rc"; } | tee "$log"
  status=0
  if [ -f "$rc" ]; then status=$(cat "$rc"); fi
  rm -f "$rc"
}
run_test "$@"
if [ "$status" -ne 0 ] && [ "$target" = android ] && grep -q "INSTALL_FAILED_UPDATE_INCOMPATIBLE" "$log" && grep -q "Existing package $nsh_host signatures" "$log"; then
  echo "device-test: $nsh_host on $device was signed with another key; uninstalling it and running once more"
  "$sdk/platform-tools/adb" -s "$device" uninstall "$nsh_host" || echo "error: could not uninstall $nsh_host from $device" >&2
  run_test "$@"
fi
rm -f "$log"
mirror_artifacts
exit $status
