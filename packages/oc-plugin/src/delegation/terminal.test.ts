import { expect, test } from "bun:test";
import { autoArchiveAfterMs, readyForAutomaticArchive, terminalSession } from "./terminal.js";

const idle = { outcome: "succeeded" as const, time: { created: 1, updated: 1, idle: 1_000_000 } };

test("the automatic archive window is ten minutes unless a number is configured", () => {
  expect(autoArchiveAfterMs({})).toBe(600_000);
  expect(autoArchiveAfterMs({ autoArchiveAfterMs: undefined })).toBe(600_000);
  // Anything that is not a number falls back rather than archiving at once or never.
  for (const value of ["500", null, true, {}, []])
    expect(autoArchiveAfterMs({ autoArchiveAfterMs: value })).toBe(600_000);
  expect(autoArchiveAfterMs({ autoArchiveAfterMs: 500 })).toBe(500);
  expect(autoArchiveAfterMs({ autoArchiveAfterMs: 0 })).toBe(0);
});

test("a session is ready exactly when its idle window has passed", () => {
  const original = Date.now;
  try {
    const window = autoArchiveAfterMs({});
    Date.now = () => idle.time.idle + window - 1;
    expect(readyForAutomaticArchive(idle, window)).toBe(false);
    Date.now = () => idle.time.idle + window;
    expect(readyForAutomaticArchive(idle, window)).toBe(true);
  } finally {
    Date.now = original;
  }
});

test("only a settled terminal outcome with no newer execution is archivable", () => {
  const time = { created: 1, updated: 1, idle: 10 };
  for (const outcome of ["succeeded", "failed", "interrupted"] as const)
    expect(terminalSession({ outcome, time })).toBe(true);
  // No outcome yet: a child that never ran, or is between admission and its first turn.
  expect(terminalSession({ outcome: undefined, time })).toBe(false);
  // 2.2.7 keeps the previous outcome and idle while a newer execution runs.
  expect(terminalSession({ outcome: "succeeded", time: { ...time, busy: 11 } })).toBe(false);
  expect(terminalSession({ outcome: "succeeded", time: { ...time, busy: 10 } })).toBe(true);
  expect(terminalSession({ outcome: "succeeded", time: { created: 1, updated: 1 } })).toBe(false);
});
