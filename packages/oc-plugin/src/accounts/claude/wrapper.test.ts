import { expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { publishProxyPath } from "./wrapper";

test("the launcher is assigned at import and survives a removed temporary directory", () => {
  const first = process.env.OPENCODE_CLAUDE_PATH!;
  expect(existsSync(first)).toBe(true);
  expect(readFileSync(first, "utf8")).toContain("OPENCODE_IMPROVED_CC_PROXY_OPTIONS=");
  expect(publishProxyPath("/opt/cc-proxy")).toBe(first);
  expect(readFileSync(join(dirname(first), "cc-proxy-path"), "utf8")).toBe("/opt/cc-proxy");
  expect(publishProxyPath("/opt/other", "/synthetic/root")).toBe(first);
  expect(JSON.parse(readFileSync(join(dirname(first), "cc-proxy-path"), "utf8"))).toEqual({
    path: "/opt/other",
    root: "/synthetic/root",
  });
  rmSync(dirname(first), { recursive: true });
  const second = publishProxyPath("/opt/cc-proxy");
  try {
    expect(second).not.toBe(first);
    expect(process.env.OPENCODE_CLAUDE_PATH).toBe(second);
    expect(readFileSync(join(dirname(second), "cc-proxy-path"), "utf8")).toBe("/opt/cc-proxy");
  } finally {
    rmSync(dirname(second), { recursive: true, force: true });
  }
});
