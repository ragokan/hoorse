#!/bin/sh
# The finger of src/features/session/dev/keyboard-drag.device.test.tsx: runs that test through scripts/device-test.sh and
# does each gesture it asks for (`FINGER <gesture> <y>...` in its log, y in points) with `adb shell input`. Screenshots,
# recordings of the drags and the test's log go to artifacts/keyboard-drag/.
#
#   scripts/android-keyboard-drag.sh
#
# The emulator is emulator-5554 (device-test.sh boots it): Android 11 or later, portrait, a docked software keyboard.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
serial=emulator-5554
sdk="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
adb() { "$sdk/platform-tools/adb" -s "$serial" "$@"; }

out="$root/artifacts/keyboard-drag"
mkdir -p "$out"
log="$out/test.log"
: > "$log"
: > "$out/keyboard.txt"

"$root/scripts/device-test.sh" android "$root/src/features/session/dev/keyboard-drag.device.test.tsx" > "$log" 2>&1 &
test_pid=$!
# The test's build takes far longer than what follows, so the emulator is set up before the first gesture.
until [ "$(adb shell getprop sys.boot_completed 2> /dev/null | tr -d '\r')" = 1 ]; do
  kill -0 "$test_pid" 2> /dev/null || { cat "$log" >&2; exit 1; }
  sleep 2
done
api=$(adb shell getprop ro.build.version.sdk | tr -d '\r')
if [ "$api" -lt 30 ]; then
  kill "$test_pid"
  echo "error: $serial is API $api; the keyboard follows a finger from API 30 on" >&2
  exit 2
fi

size=$(adb shell wm size | tr -d '\r' | sed -n 's/.*size: //p' | tail -1)
density=$(adb shell wm density | tr -d '\r' | sed -n 's/.*density: //p' | tail -1)
# A quarter across: the list's scroll-to-bottom button floats at its middle and takes a finger that starts on it.
x=$((${size%x*} / 4))
height=${size#*x}
px() { echo $(($1 * density / 160)); }
# Far enough down the keyboard that a release there sends it away.
low=$((height * 88 / 100))

# An emulator has a hardware keyboard: show the software one anyway, and put the setting back.
shown=$(adb shell settings get secure show_ime_with_hard_keyboard | tr -d '\r')
adb shell settings put secure show_ime_with_hard_keyboard 1
restore() {
  if [ "$shown" = null ]; then
    adb shell settings delete secure show_ime_with_hard_keyboard > /dev/null
  else
    adb shell settings put secure show_ime_with_hard_keyboard "$shown"
  fi
}
trap restore EXIT

down() { adb shell input motionevent DOWN "$x" "$1"; }
up() { adb shell input motionevent UP "$x" "$1"; }
# move FROM TO: eight steps in one shell, so adb's round trips put no pause between them.
move() {
  steps=""
  for i in 1 2 3 4 5 6 7 8; do
    steps="$steps input motionevent MOVE $x $(($1 + ($2 - $1) * i / 8));"
  done
  adb shell "$steps"
}
# A screenshot, and whether the system says the keyboard is up.
shot() {
  adb exec-out screencap -p > "$out/$1.png"
  echo "$1 $(adb shell dumpsys input_method | tr -d '\r' | grep -o 'mInputShown=[a-z]*' | head -1)" | tee -a "$out/keyboard.txt"
}
# record NAME SECONDS: in the background; fetch_recordings waits for them.
recordings=""
record() {
  adb shell screenrecord --time-limit "$2" "/sdcard/keyboard-drag-$1.mp4" &
  recordings="$recordings $!:$1"
  sleep 1
}
fetch_recordings() {
  for recording in $recordings; do
    wait "${recording%%:*}" || true
    name=${recording#*:}
    adb pull "/sdcard/keyboard-drag-$name.mp4" "$out/$name.mp4" > /dev/null || true
    adb shell rm -f "/sdcard/keyboard-drag-$name.mp4"
  done
}

step=0
while :; do
  step=$((step + 1))
  while :; do
    asked=$(sed -n 's/.*FINGER \([a-z][a-z-]*[ 0-9]*\).*/\1/p' "$log" | sed -n "${step}p")
    [ -n "$asked" ] && break
    kill -0 "$test_pid" 2> /dev/null || break 2
    sleep 1
  done
  echo "step $step: $asked"
  # shellcheck disable=SC2086
  set -- $asked
  name="$step-$1"
  case $1 in
    tap-field)
      # The field's text line with the keyboard down, in thousandths of the screen's height: a sheet's layout does not
      # say where the sheet rests.
      adb shell input tap "$x" $((height * $2 / 1000))
      ;;
    above)
      shot "$name-before"
      down "$(px "$2")"; move "$(px "$2")" "$(px "$3")"; up "$(px "$3")"
      sleep 2; shot "$name-after"
      ;;
    into)
      shot "$name-before"
      record "$name" 20
      down "$(px "$2")"; move "$(px "$2")" "$low"
      sleep 1; shot "$name-held"
      ;;
    release-low)
      up "$low"
      sleep 2; shot "$name"
      ;;
    back-up)
      move "$low" "$(px "$2")"
      shot "$name-held"
      up "$(px "$2")"
      sleep 2; shot "$name-released"
      ;;
    back-key)
      adb shell input keyevent 4
      sleep 2; shot "$name"
      ;;
    flick-above)
      record "$name" 6
      adb shell input swipe "$x" "$(px "$2")" "$x" "$(px "$3")" 70
      sleep 2; shot "$name"
      ;;
    flick-into)
      record "$name" 6
      adb shell input swipe "$x" "$(px "$2")" "$x" "$low" 120
      sleep 2; shot "$name"
      ;;
    *) echo "error: unknown gesture $1" >&2 ;;
  esac
done

status=0
wait "$test_pid" || status=$?
fetch_recordings
grep -v '^warn ' "$log" | tail -30
echo "screenshots, recordings and the log: $out"
exit "$status"
