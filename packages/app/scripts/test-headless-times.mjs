// Parse a headless sweep log (test-headless.mjs output) into per-file seconds for
// sharding and `--record-times`. The log may combine stdout and stderr (rb.sh redirects
// 2>&1): `ok: <file>` (and `cached: <file>`) stdout lines can arrive before that file's
// test lines and duration summary, so block order cannot attribute a summary to a file.
// Track the current file from the `✓ <file> › <test>` lines instead.
//
// NSH 0.10 capitalises the first letter of every status line (`✓ Src/app/back.test.tsx › …`), so a
// name from a ✓ line resolves against the sweep's own file list, ignoring case.
const seconds = (text) => {
  const mins = /^(?:([0-9]+)m )?([0-9.]+)s$/.exec(text);
  if (mins) return Number(mins[1] ?? 0) * 60 + Number(mins[2]);
  const millis = /^([0-9.]+)ms$/.exec(text);
  return millis ? Number(millis[1]) / 1000 : 0;
};

const TEST_LINE = /^✓ (\S+) › /;
const SUMMARY_LINE = /^✓ \d+ tests?: \d+ passed, \d+ failed \((.*)\)$/;

export function parseSweepTimes(text, files = []) {
  const times = {};
  const listed = new Map(files.map((file) => [file.toLowerCase(), file]));
  let current = null;
  for (const raw of text.split("\n")) {
    const line = raw.replace(/\x1b\[[0-9;]*m/g, "");
    const test = TEST_LINE.exec(line);
    if (test) {
      current = listed.get(test[1].toLowerCase()) ?? test[1];
      continue;
    }
    const summary = SUMMARY_LINE.exec(line);
    if (summary && current) {
      times[current] = Math.round(seconds(summary[1]) * 10) / 10;
    }
  }
  return Object.fromEntries(Object.keys(times).sort().map((file) => [file, times[file]]));
}
