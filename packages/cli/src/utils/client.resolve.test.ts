import { describe, expect, it } from "bun:test";
import { resolveDaemonPassword } from "./client.js";

describe("daemon password", () => {
  it.each([
    ["  correct-password\r\n\n", "correct-password"],
    ["correct-password", "correct-password"],
    [" \t\r\n", undefined],
    ["", undefined],
    [undefined, undefined],
  ])("normalizes the environment password like the daemon (%j)", (value, expected) => {
    const previous = process.env.HOORSE_PASSWORD;
    if (value === undefined) delete process.env.HOORSE_PASSWORD;
    else process.env.HOORSE_PASSWORD = value;
    try {
      expect(resolveDaemonPassword()).toBe(expected);
    } finally {
      if (previous === undefined) delete process.env.HOORSE_PASSWORD;
      else process.env.HOORSE_PASSWORD = previous;
    }
  });
});
