// FakeTransport's extension points (`addRoute`, `addRpcHandler`): ahead of the fixture, `next()`
// to edit its answer, `FakeCallError` refusals, removal, and calls still recorded and failable.
import { expect, test } from "nsh/test";
import { OpenCodeApi } from "../api";
import { FakeCallError, FakeTransport, buildFixture } from "./index";

// A transport no host reads, so only the test's own calls reach it.
function setup() {
  const fake = new FakeTransport(buildFixture(Date.now()));
  return { core: { dispose() {} }, fake, api: new OpenCodeApi(fake) };
}

test("an RPC handler answers ahead of the fixture and gets the folder; undefined passes", async () => {
  const { core, fake, api } = setup();
  const seen: [string, unknown, string | undefined][] = [];
  const remove = fake.addRpcHandler((method, input, directory) => {
    seen.push([method, input, directory]);
    return method === "info.get" ? { output: { controlFolder: "/elsewhere" } } : undefined;
  });
  expect(await api.info()).toEqual({ controlFolder: "/elsewhere" });
  const hidden = await api.hiddenProjects();
  expect(Array.isArray(hidden.projectIDs)).toBe(true);
  await api.rpc("catalog.agent.list", {}, "/w/app").catch(() => null);
  expect(seen.map(([method]) => method)).toEqual(["info.get", "projects.hidden.list", "catalog.agent.list"]);
  expect(seen[2]![2]).toBe("/w/app");
  remove();
  expect((await api.info()).controlFolder).not.toBe("/elsewhere");
  core.dispose();
});

test("a route can answer, pass, or edit the fixture's answer through next()", async () => {
  const { core, fake, api } = setup();
  let nextCalls = 0;
  fake.addRoute((call) => (call.path === "/api/ext/ping" ? { status: 200, headers: {}, body: { encoding: "json", data: { pong: true } } } : undefined));
  fake.addRoute(async (call, next) => {
    if (call.path !== "/api/rpc/opencode-improved/projects.hidden.list") return undefined;
    nextCalls++;
    const result = await next();
    await next(); // once, however often it is called
    const data = result.body.encoding === "json" ? (result.body.data as { output: { projectIDs: string[]; rev: number } }) : null;
    return { ...result, body: { encoding: "json", data: { output: { ...data!.output, projectIDs: ["prj_edited"] } } } };
  });
  expect(await api.native("GET", "/api/ext/ping")).toEqual({ pong: true });
  expect((await api.hiddenProjects()).projectIDs).toEqual(["prj_edited"]);
  expect(nextCalls).toBe(1);
  // Unknown routes still reach the fixture; every call is recorded once.
  const before = fake.calls.length;
  await api.listAllSessions();
  expect(fake.calls.length - before).toBeGreaterThan(0);
  expect(fake.calls.filter((call) => call.path === "/api/ext/ping").length).toBe(1);
  core.dispose();
});

test("FakeCallError answers with its body and status; failures still apply first", async () => {
  const { core, fake, api } = setup();
  fake.addRpcHandler((method) => {
    if (method === "config.write") throw new FakeCallError(409, { _tag: "RpcError", message: "Changed elsewhere", data: { code: "conflict" } }, "Changed elsewhere");
    return undefined;
  });
  const refused = await api.rpc("config.write", {}).catch((error: unknown) => error);
  expect((refused as { status?: number }).status).toBe(409);
  expect((refused as Error).message).toContain("Changed elsewhere");
  // Errors inside next() come back as responses, as from call().
  fake.addRoute(async (call, next) => (call.path.endsWith("/missing-session-check") ? next() : undefined));
  const missing = await api.native("GET", "/api/session/ses_none/missing-session-check").catch((error: unknown) => error);
  expect((missing as { status?: number }).status).toBe(404);
  fake.failures.set("POST /api/rpc/opencode-improved/config.write", new Error("offline"));
  await expect(api.rpc("config.write", {})).rejects.toThrow("offline");
  core.dispose();
});