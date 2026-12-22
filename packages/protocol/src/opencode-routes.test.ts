import { expect, test } from "bun:test";
import { openCodeRoutes } from "./opencode-routes.js";

test("the automation routes the schedules screen uses are allowlisted with the manage permission", () => {
  const automation = openCodeRoutes.filter((route) =>
    route.path.startsWith("/api/experimental/automation"),
  );
  const find = (method: string, path: string) =>
    automation.find((route) => route.method === method && route.path === path);

  expect(find("GET", "/api/experimental/automation")?.operation).toBe(
    "experimental.automation.list",
  );
  expect(find("POST", "/api/experimental/automation")?.permissions).toEqual([
    "automation.manage",
    "session.write",
  ]);
  for (const action of ["pause", "resume", "run"]) {
    const route = find("POST", `/api/experimental/automation/{automationID}/${action}`);
    expect(route?.operation).toBe(`experimental.automation.${action}`);
    expect(route?.permissions).toEqual(["automation.manage"]);
    expect(route?.scope).toBe("host");
  }
  expect(find("DELETE", "/api/experimental/automation/{automationID}")?.permissions).toEqual([
    "automation.manage",
  ]);
});

// The session menu's Remove worktree deletes a folder, so it needs session.manage and files.write. Agents create
// worktrees through OpenCode itself: the tunnel lists no worktree.create.
test("worktree remove is allowlisted with manage and file-write permissions, and create is not", () => {
  const find = (method: string) =>
    openCodeRoutes.find((route) => route.method === method && route.path === "/api/worktree");
  expect(find("GET")).toMatchObject({ operation: "worktree.list", permissions: ["session.read"] });
  expect(find("POST")).toBeUndefined();
  expect(find("DELETE")).toMatchObject({
    operation: "worktree.remove",
    permissions: ["session.manage", "files.write"],
    scope: "host",
    body: "worktreeRemove",
  });
});

// OpenCode answers a slash command only after it has prepared it (a command's shell lines run first), so it may take
// far longer than a call's default 30 seconds. Cut off there, the command never runs.
test("a slash command may take as long as a generation", () => {
  const timeout = (operation: string) =>
    openCodeRoutes.find((route) => route.operation === operation)?.timeoutMs;
  expect(timeout("session.command")).toBe(10 * 60_000);
  expect(timeout("session.command")).toBe(timeout("session.generate"));
  expect(timeout("session.prompt")).toBeUndefined();
});
