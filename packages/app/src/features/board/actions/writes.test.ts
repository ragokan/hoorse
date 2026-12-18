// The Board's writes: each one's request, what its gate says before any request, and what each refusal tells the user.
//   nsh test src/features/board/actions/writes.test.ts
import { expect, test } from "nsh/test";
import { createFixtureCore, fixtureTransport } from "../../../core/fixtures";
import { until } from "../../../core/ext/test-support";
import { installActionsFixture, ISSUE, STATUS_PROJECT, type ActionsFixtureOptions } from "../dev/actions-fixture";
import { BOARD_OUTDATED } from "../api";
import { boardRefreshes } from "../store";
import { assignBlock, assignToMe, setProjectStatus, setWatching, statusBlock, watchBlock } from "./writes";

async function ready(options?: ActionsFixtureOptions) {
  const core = createFixtureCore({ offlineHost: false });
  const host = core.host("local")!;
  await until(() => host.phase() === "ready", "the fixture host");
  const board = installActionsFixture(fixtureTransport(core), options);
  return { core, host, board };
}

const DETAIL = { canUpdate: true, canSubscribe: true, assignees: [] as string[], repo: ISSUE.repo };

// ---- gates: no request is tried when one says no ----

test("the Status can't be written without write access or a Status field, and each says why", () => {
  expect(statusBlock(STATUS_PROJECT)).toBeNull();
  expect(statusBlock({ ...STATUS_PROJECT, canWrite: false })).toBe("You can't edit Aurora v2");
  expect(statusBlock({ ...STATUS_PROJECT, statusField: null })).toBe("Aurora v2 has no Status field");
});

test("Assign to me needs edit access and an item that isn't yours already; Watch needs subscribe access", () => {
  expect(assignBlock(DETAIL, "demo-dev")).toBeNull();
  expect(assignBlock({ ...DETAIL, canUpdate: false }, "demo-dev")).toBe("You can't assign in northwind/aurora");
  expect(assignBlock({ ...DETAIL, assignees: ["Demo-Dev"] }, "demo-dev")).toBe("Already assigned to you");
  // Without a known login the gate can't tell, and GitHub's answer decides.
  expect(assignBlock({ ...DETAIL, assignees: ["demo-dev"] }, null)).toBeNull();
  expect(watchBlock(DETAIL)).toBeNull();
  expect(watchBlock({ ...DETAIL, canSubscribe: false })).toBe("You can't watch in northwind/aurora");
});

// ---- requests ----

test("each write sends the plugin's request and answers ok, and a landed write reads the Board again", async () => {
  const { core, host, board } = await ready();
  expect(await setProjectStatus(host, STATUS_PROJECT, "opt_done")).toEqual({ ok: true });
  // The write landed: the nav row's count and the sources are read again (the shown project and item follow boardRefreshes()).
  expect(board.calls.map((call) => call.method)).toEqual(["board.status.set", "board.mine", "board.sources.get"]);
  expect(boardRefreshes()).toBeGreaterThan(0);
  expect(await assignToMe(host, ISSUE)).toEqual({ ok: true });
  expect(await setWatching(host, ISSUE.ref, true)).toEqual({ ok: true });
  expect(await setWatching(host, ISSUE.ref, false)).toEqual({ ok: true });
  expect(board.calls.filter((call) => !call.method.startsWith("board.mine") && call.method !== "board.sources.get")).toEqual([
    { method: "board.status.set", input: { projectId: "PVT_aurora", itemId: "PVTI_387", fieldId: "PVTSSF_status", optionId: "opt_done" } },
    { method: "board.assign", input: { ref: ISSUE.ref } },
    { method: "board.subscribe", input: { ref: ISSUE.ref, on: true } },
    { method: "board.subscribe", input: { ref: ISSUE.ref, on: false } },
  ]);
  core.dispose();
});

test("a project without a Status field sends nothing", async () => {
  const { core, host, board } = await ready();
  expect(await setProjectStatus(host, { ...STATUS_PROJECT, statusField: null }, "opt_done")).toEqual({
    ok: false,
    reason: "Aurora v2 has no Status field",
  });
  expect(board.calls).toEqual([]);
  core.dispose();
});

// ---- refusals ----

test("a Status write that needs the project scope says which command grants it, on which host", async () => {
  const { core, host } = await ready({ refuse: { status: ["scope", "Resource not accessible by personal access token"] } });
  expect(await setProjectStatus(host, STATUS_PROJECT, "opt_done")).toEqual({
    ok: false,
    reason: "Needs the project scope on studio: gh auth refresh -s project",
  });
  core.dispose();
});

test("a forbidden Status write names the project, a forbidden assign names the repository", async () => {
  const { core, host } = await ready({ refuse: { status: ["forbidden", "FORBIDDEN"], assign: ["forbidden", "FORBIDDEN"] } });
  expect(await setProjectStatus(host, STATUS_PROJECT, "opt_done")).toEqual({ ok: false, reason: "You can't edit Aurora v2" });
  expect(await assignToMe(host, ISSUE)).toEqual({ ok: false, reason: "You can't assign in northwind/aurora" });
  core.dispose();
});

test("a failed watch, and any other code, show the plugin's own message", async () => {
  const { core, host } = await ready({ refuse: { subscribe: ["failed", "GitHub returned a 502"], status: ["not_found", "The project item was removed"] } });
  expect(await setWatching(host, ISSUE.ref, true)).toEqual({ ok: false, reason: "GitHub returned a 502" });
  expect(await setProjectStatus(host, STATUS_PROJECT, "opt_done")).toEqual({ ok: false, reason: "The project item was removed" });
  core.dispose();
});

test("a host whose plugin predates the Board says to update it", async () => {
  const { core, host } = await ready({ outdated: true });
  expect(await setProjectStatus(host, STATUS_PROJECT, "opt_done")).toEqual({ ok: false, reason: BOARD_OUTDATED });
  expect(await assignToMe(host, ISSUE)).toEqual({ ok: false, reason: BOARD_OUTDATED });
  expect(await setWatching(host, ISSUE.ref, true)).toEqual({ ok: false, reason: BOARD_OUTDATED });
  core.dispose();
});
