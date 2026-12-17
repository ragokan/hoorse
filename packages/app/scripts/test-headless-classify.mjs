// How a finished `nsh test` attempt is classified for the sweep runner
// (scripts/test-headless.mjs): infrastructure the OS did to the run, or the test's own result.
// Only a SIGKILL counts as infrastructure (jetsam/OOM, or an external kill): the runner process
// NSH reports, or the nsh process itself. A crash (any other signal, or a non-zero exit) is the
// test's own failure: the sweep runs it again alone at the end (test-headless.mjs). One build race is infrastructure too: NSH
// reporting the test runner missing in the shared target directory (ENOENT after a build
// another parallel invocation relinked). NSH locks the describe program against that
// since #5951, so a missing describe program is a failure.
// When NSH reports its runner died mid-answer
// ("Broken pipe"), the child's exit code/signal is returned for the log next to that line; on
// its own it says nothing about the runner, so with a plain non-zero exit it stays a failure.

const SUMMARY =
  /^([✓✗]|error)[ \t]+(\d+)[ \t]+tests?:[ \t]+(\d+)[ \t]+passed,[ \t]+(\d+)[ \t]+failed(?:,[ \t]+(\d+)[ \t]+skipped)?(?:[ \t]+\([^)]*\))?[ \t]*$/gm;
const BROKEN_PIPE = /answer the runner: Broken pipe/;

/**
 * The runner printed exactly one complete, clean all-passed summary, with no failure marker or crash
 * text, and NSH reported the Broken pipe after it. NSH writes the test lines, the summary and that
 * error to stderr (stdout is empty), so parse the combined stream. A newer/older summary with
 * passed != declared, zero tests, skipped tests, any failure summary or ✗ marker, or a Broken pipe
 * before the summary stays a failure.
 */
function cleanAllPassedBeforeBrokenPipe(text) {
  const summaries = [...text.matchAll(SUMMARY)];
  if (summaries.length !== 1) return false;
  const [summary] = summaries;
  const [line, mark, declared, passed, failed, skipped] = summary;
  if (mark !== "✓") return false;
  if (!(Number(declared) > 0 && Number(passed) === Number(declared) && Number(failed) === 0 && Number(skipped ?? 0) === 0))
    return false;
  if (/^✗(?:\s|$)/m.test(text) || /^FAILED:/m.test(text)) return false;
  const pipe = text.search(BROKEN_PIPE);
  return pipe >= summary.index + line.length;
}

export function classifyAttempt({ code, timedOut, signalCode, stdout, stderr }) {
  const text = `${stdout}\n${stderr}`.replace(/\r\n/g, "\n");
  const brokenPipe = BROKEN_PIPE.test(text);
  const exitNote = brokenPipe ? `nsh exit code=${code} signal=${signalCode ?? "none"}` : null;
  if (timedOut) return { infra: null, exitNote };
  if (/target\/debug\/nsh-app-\S+-test: No such file or directory/.test(text))
    return { infra: "test runner missing (parallel build race)", exitNote };
  const runner = text.match(/exited with signal: (\d+) \(([^)]+)\)/);
  if (runner)
    return { infra: runner[1] === "9" ? "runner exited with signal: 9 (SIGKILL)" : null, exitNote };
  if (signalCode) return { infra: signalCode === "SIGKILL" ? "killed by signal SIGKILL" : null, exitNote };
  if (brokenPipe && cleanAllPassedBeforeBrokenPipe(text))
    return { infra: "nsh lost the runner pipe after all tests passed", exitNote };
  return { infra: null, exitNote };
}
