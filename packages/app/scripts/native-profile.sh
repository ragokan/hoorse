#!/bin/sh
# Native (AppKit) profile of one scenario of a test file, on the Mac that has the display (run it through rb.sh on that host):
#   native-profile.sh <test file> <test name filter> <start marker> <end marker> <sample seconds> <out dir>
# Runs `nsh test --target macos --fps -v` on the file, waits for the START marker the test prints, then samples the app's
# process (`sample`, 1 ms interval), reads its CPU time and footprint before and after, and waits for the test to end.
# EXTRA=--trace adds nsh flags (a mount-batch and commit-time trace). Reads nothing of the user's apps: it only follows the test's own process tree.
FILE="$1"; FILTER="$2"; START="$3"; END="$4"; SECS="$5"; OUT="$6"
mkdir -p "$OUT"
nsh test --target macos --fps -v $EXTRA "$FILE" --filter "$FILTER" > "$OUT/run.log" 2>&1 &
NSHPID=$!
desc() { for c in $(pgrep -P "$1"); do echo "$c"; desc "$c"; done; }
i=0
while ! grep -q "$START" "$OUT/run.log" 2>/dev/null; do
  sleep 0.5; i=$((i+1))
  if [ $i -gt 1200 ]; then echo "start marker never printed"; break; fi
  kill -0 $NSHPID 2>/dev/null || { echo "nsh test ended before the start marker"; break; }
done
# The app is the test's macOS host (nsh-app-<name>-macos-host); its path holds "cargo-target", so match the name, not the path.
APP=$(for p in $(desc $NSHPID); do ps -o pid=,comm= -p "$p" 2>/dev/null; done | grep "macos-host" | head -1 | awk '{print $1}')
echo "app pid: $APP" > "$OUT/pids.txt"
for p in $(desc $NSHPID); do ps -o pid=,ppid=,rss=,cputime=,comm= -p "$p" 2>/dev/null; done >> "$OUT/pids.txt"
if [ -n "$APP" ]; then
  uptime > "$OUT/load-before.txt"
  ps -o cputime=,rss= -p "$APP" > "$OUT/cpu-before.txt"
  footprint "$APP" > "$OUT/footprint-before.txt" 2>&1
  sample "$APP" "$SECS" 1 -file "$OUT/sample.txt" > "$OUT/sample-stdout.txt" 2>&1
  ps -o cputime=,rss= -p "$APP" > "$OUT/cpu-after.txt"
  footprint "$APP" > "$OUT/footprint-after.txt" 2>&1
  vmmap -summary "$APP" > "$OUT/vmmap-after.txt" 2>&1
  uptime > "$OUT/load-after.txt"
fi
wait $NSHPID
echo "nsh test exit $?" >> "$OUT/pids.txt"
