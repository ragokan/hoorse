import { expect, test } from "bun:test";
import { isOwnedPoolResume, POOL_RESUME_NAME, POOL_RESUME_PROMPT } from "./pool-resume";

const own = {
  id: "auto_1",
  name: POOL_RESUME_NAME,
  sessionID: "ses_1",
  trigger: { type: "at", at: 1 },
  action: { type: "prompt", prompt: POOL_RESUME_PROMPT, to: { session: "ses_1" } },
  status: "active",
};

test("only the plugin's one-shot prompt to the same session is owned", () => {
  expect(isOwnedPoolResume(own, "ses_1")).toBe(true);
  expect(isOwnedPoolResume(own, "ses_2")).toBe(false);
  expect(isOwnedPoolResume({ ...own, name: "Other" }, "ses_1")).toBe(false);
  expect(isOwnedPoolResume({ ...own, trigger: { type: "cron" } }, "ses_1")).toBe(false);
  expect(
    isOwnedPoolResume({ ...own, action: { ...own.action, to: { session: "ses_2" } } }, "ses_1"),
  ).toBe(false);
  expect(isOwnedPoolResume({ ...own, action: { ...own.action, prompt: "Resume" } }, "ses_1")).toBe(
    false,
  );
  for (const value of [null, [], "x", { ...own, action: null }, { ...own, trigger: [] }])
    expect(isOwnedPoolResume(value, "ses_1")).toBe(false);
});
