import { expect, test } from "bun:test";
import { automaticInput, isNewWorkInput, parentWorkInput } from "./input-provenance";

test("unmarked native prompts remain new human work", () => {
  for (const metadata of [undefined, null, {}, { source: "human", unrelated: true }])
    expect(isNewWorkInput(metadata)).toBe(true);
});

test("explicit parent prompts start new child work generations", () => {
  expect(parentWorkInput()).toEqual({
    opencodeImprovedInput: { type: "parent-work", kind: "parent-send" },
  });
  expect(parentWorkInput("delegation-start")).toEqual({
    opencodeImprovedInput: { type: "parent-work", kind: "delegation-start" },
  });
  expect(isNewWorkInput(parentWorkInput("parent-send"))).toBe(true);
  expect(isNewWorkInput(parentWorkInput("delegation-start"))).toBe(true);
});

test.each([
  "completion",
  "attention",
  "child-input",
  "quota-recovery",
  "watch",
  "future-automatic-input",
])("%s cannot replenish a spent automatic-resume budget", (kind) => {
  expect(automaticInput(kind)).toEqual({
    opencodeImprovedInput: { type: "automatic", kind },
  });
  expect(isNewWorkInput(automaticInput(kind))).toBe(false);
});

test("native automation and legacy schedule provenance win over explicit parent work", () => {
  for (const key of ["automation", "schedule"])
    for (const value of [{ id: "automatic" }, {}, null, false, "automatic", undefined]) {
      expect(isNewWorkInput({ [key]: value })).toBe(false);
      expect(isNewWorkInput({ ...parentWorkInput(), [key]: value })).toBe(false);
    }
});

test("a message another session sent is not new human work", () => {
  expect(isNewWorkInput({ sessionOrigin: { sessionID: "ses_other" } })).toBe(false);
});

test("unknown or malformed reserved provenance fails closed", () => {
  for (const provenance of [
    undefined,
    null,
    false,
    "parent-work",
    [],
    {},
    { type: "unknown", kind: "parent-send" },
    { type: "parent-work" },
    { type: "parent-work", kind: "future-kind" },
    { type: "parent-work", kind: "completion" },
    { type: "automatic", kind: "parent-send" },
  ])
    expect(isNewWorkInput({ opencodeImprovedInput: provenance })).toBe(false);
});
