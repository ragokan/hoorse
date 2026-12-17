// What the sweep (test-headless.mjs) keeps of a failure it retries: a failed file runs once more,
// alone, after everything else has finished, and one that passes then is a flake, not a failure.

/** Lines that say what went wrong, in the order a runner prints them. */
const CAUSE = /^(?:✗|\(fail\)|error\b|FAILED\b)|no pressable view|timed out|Expected|Received|never (?:happened|appeared)/i;

/** The first line of a failed attempt's output that names the cause, else its last line, trimmed. */
export function firstError(output, timedOut = false, limitMs = 0) {
  if (timedOut) return `timed out after ${limitMs / 1000}s`;
  const lines = output
    .replace(/\x1b\[[0-9;]*m/g, "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const line = lines.find((entry) => CAUSE.test(entry)) ?? lines.at(-1) ?? "no output";
  return line.length > 200 ? `${line.slice(0, 199)}…` : line;
}

/** More failures than this are a broken change, not flakes: the rest fail without a second run. */
export const RETRY_CAP = 12;

/** The suspects to run again, in sweep order, and those left failed. */
export function splitSuspects(suspects, cap = RETRY_CAP) {
  const sorted = [...suspects].sort((a, b) => a.index - b.index);
  return { again: sorted.slice(0, cap), failed: sorted.slice(cap) };
}
