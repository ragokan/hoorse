import { expect, test } from "bun:test";
import { activePoolResumeRows, POOL_RESUME_NAME, POOL_RESUME_PROMPT } from "./pool-resume.js";

const prompt =
  "[Automatic Claude quota recovery]\nThis is an automatic scheduled resume, not a new request from the user. Before doing any work, check the session history; count only user-authored messages, not automatic schedule messages. If any user message arrived after the usage-limit stop, do nothing: do not use tools, resume work, or create another schedule; end this turn immediately. Otherwise, resume the interrupted work in this session. Keep the same task and model; do not repeat completed work.";

const owned = {
  id: "aut_recovery",
  sessionID: "ses_waiting",
  name: "Claude pool auto-resume",
  trigger: { type: "at", at: "2026-11-14T12:00:00.000Z" },
  action: { type: "prompt", prompt, to: { session: "ses_waiting" } },
  status: "active",
  nextDueAt: 1_794_528_000_000,
};

test("projects the exact current plugin ownership and native deadline from an unwrapped array", () => {
  expect(POOL_RESUME_NAME).toBe("Claude pool auto-resume");
  expect(POOL_RESUME_PROMPT).toBe(prompt);
  expect(activePoolResumeRows([owned], "ses_waiting")).toEqual([
    { id: "aut_recovery", sessionID: "ses_waiting", nextDueAt: 1_794_528_000_000 },
  ]);
});

test.each([
  { name: "My recovery" },
  { name: "Claude pool auto-resume " },
  { action: { type: "code", code: prompt } },
  { action: { type: "prompt", prompt: prompt + "\n", to: { session: "ses_waiting" } } },
  { action: { type: "prompt", prompt: "Resume work", to: { session: "ses_waiting" } } },
  { action: { type: "prompt", prompt, to: { session: "ses_other" } } },
  { action: { type: "prompt", prompt, to: { subagent: "build" } } },
  { trigger: { type: "every", every: "5 minutes" } },
  { trigger: null },
  { action: null },
  { sessionID: "ses_other" },
  { status: "done" },
  { status: "paused" },
  { status: "failed" },
  { id: "" },
  { id: "  " },
  { id: null },
])("does not claim an unowned, inactive or unidentified row: %j", (change) => {
  expect(activePoolResumeRows([{ ...owned, ...change }], "ses_waiting")).toEqual([]);
});

test.each([
  undefined,
  null,
  "1794528000000",
  "2026-11-12T12:00:00Z",
  -1,
  0.5,
  NaN,
  Infinity,
  -Infinity,
  Number.MAX_SAFE_INTEGER,
  8_640_000_000_000_001,
  {},
])("retains owned active rows for cancellation without promising an unsafe deadline: %j", (due) => {
  expect(activePoolResumeRows([{ ...owned, nextDueAt: due }], "ses_waiting")).toEqual([
    { id: "aut_recovery", sessionID: "ses_waiting", nextDueAt: null },
  ]);
});

test("accepts zero and the inclusive Date upper bound without parsing timestamps", () => {
  expect(
    activePoolResumeRows(
      [
        { ...owned, nextDueAt: 0 },
        { ...owned, id: "aut_later", nextDueAt: 8_640_000_000_000_000 },
      ],
      "ses_waiting",
    ),
  ).toEqual([
    { id: "aut_recovery", sessionID: "ses_waiting", nextDueAt: 0 },
    { id: "aut_later", sessionID: "ses_waiting", nextDueAt: 8_640_000_000_000_000 },
  ]);
});

test.each([undefined, null, {}, { data: [owned] }, "[]"])(
  "rejects malformed or still-wrapped list input: %j",
  (value) => expect(activePoolResumeRows(value, "ses_waiting")).toEqual([]),
);

test("ignores malformed siblings without losing all owned cancellation targets", () => {
  expect(
    activePoolResumeRows(
      [null, {}, owned, { ...owned, id: "sch_no_time", nextDueAt: null }],
      "ses_waiting",
    ),
  ).toEqual([
    { id: "aut_recovery", sessionID: "ses_waiting", nextDueAt: 1_794_528_000_000 },
    { id: "sch_no_time", sessionID: "ses_waiting", nextDueAt: null },
  ]);
});
