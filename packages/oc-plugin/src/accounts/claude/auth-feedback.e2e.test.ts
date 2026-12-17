import { expect, test } from "bun:test";
import { join } from "node:path";
import { fixture } from "./auto-resume-fixture";

// Fake Claude's result error stands in for Claude Code's local auth failure (`auth_expired`).
const AUTH_EXPIRED = "Failed to authenticate: OAuth session expired and could not be refreshed";

test("a local Claude auth error checks the launched account once and relaunches the turn once", async () => {
  const service = await fixture({ authFeedback: true });
  try {
    await Bun.write(service.env.S1_RESULT_ERROR!, AUTH_EXPIRED);
    const id = await service.create();
    await service.call(`/api/session/${id}/prompt`, { text: "Use a dead login" });
    await service.call(`/api/experimental/session/${id}/wait`, {});
    expect(await service.records(".auth-checks")).toEqual(["fixture-account"]);
    // The original attempt and one relaunch, which the proxy would place on the next account.
    expect(await service.records(".prompts")).toHaveLength(2);
    const again = await service.create();
    await service.call(`/api/session/${again}/prompt`, { text: "Within the minute" });
    await service.call(`/api/experimental/session/${again}/wait`, {});
    expect(await service.records(".auth-checks")).toEqual(["fixture-account"]);
  } finally {
    await service.cleanup();
  }
}, 90_000);

test("a pool host in another process answers the launched account and the failed login late, and the turn still relaunches once", async () => {
  const service = await fixture({ authFeedback: "async" });
  try {
    await Bun.write(service.env.S1_RESULT_ERROR!, AUTH_EXPIRED);
    const id = await service.create();
    await service.call(`/api/session/${id}/prompt`, { text: "Use a dead login" });
    await service.call(`/api/experimental/session/${id}/wait`, {});
    expect(await service.records(".auth-checks")).toEqual(["fixture-account"]);
    expect(await service.records(".prompts")).toHaveLength(2);
  } finally {
    await service.cleanup();
  }
}, 90_000);

test("ordinary Claude errors never check an account", async () => {
  const service = await fixture({ authFeedback: true });
  try {
    await Bun.write(service.env.S1_RESULT_ERROR!, "API Error: 500 upstream exploded");
    const id = await service.create();
    await service.call(`/api/session/${id}/prompt`, { text: "Ordinary failure" });
    await service.call(`/api/experimental/session/${id}/wait`, {});
    expect(await service.records(".auth-checks")).toEqual([]);
  } finally {
    await service.cleanup();
  }
}, 90_000);

test("an auth error after a tool ran still checks the account but never replays the turn", async () => {
  const service = await fixture({ authFeedback: true });
  try {
    await Bun.write(service.env.S1_RESULT_ERROR!, AUTH_EXPIRED);
    // The fixture's read tool runs at once instead of parking.
    await Bun.write(join(service.root, "parked.txt"), "READ");
    await Bun.write(service.env.S1_LOG + ".release", "ready");
    const id = await service.create();
    await service.call(`/api/session/${id}/prompt`, { text: "PARKED TOOL_THEN_ERROR" });
    await service.call(`/api/experimental/session/${id}/wait`, {});
    expect(await service.records(".tools")).toHaveLength(1);
    expect(await service.records(".auth-checks")).toEqual(["fixture-account"]);
    // One launch and no relaunch of a turn that already ran a tool.
    expect(await service.records(".prompts")).toHaveLength(1);
  } finally {
    await service.cleanup();
  }
}, 90_000);
