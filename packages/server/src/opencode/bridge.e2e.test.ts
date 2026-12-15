import { OPENCODE_IMPROVED_ROOT } from "../../../../test-utils/opencode-plugin";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  isOpenCodeFolderMissing,
  type OpenCodeCallRequest,
  type OpenCodeNativeEvent,
  type OpenCodeOutbound,
  type OpenCodeReplayCursor,
} from "@hoorse/protocol/opencode";
import { waitFor } from "../../../../test-utils/bun.js";
import { testOpenCodeVersion } from "../../../../test-utils/opencode-binary.js";
import { awaitLocationActivation } from "../../../../test-utils/opencode.js";
import { OpenCodeBridge, type OpenCodePermission } from "./index.js";
import { bridgeClient } from "./sdk-fetch.js";
import { ClientError, isSessionNotFoundError } from "@opencode/client";
import type { OpenCodeFault } from "./connection.js";
import { isolatedOpenCode } from "./test-utils/isolated.js";
import { openCodeRoutes } from "@hoorse/protocol/opencode-routes";
import { createTestHoorseDaemon } from "../server/test-utils/hoorse-daemon.js";
import { nativeFolderFind } from "../server/session/server-control/server-control-session.js";
import { openSessionSocket } from "../server/test-utils/websocket-client.js";
import { listFolderDirectory, nativeFolderList } from "../server/file-explorer/native-list.js";

let service: Awaited<ReturnType<typeof isolatedOpenCode>>;
let bridge: OpenCodeBridge;
const OWNER: readonly OpenCodePermission[] = [
  "daemon.read",
  "daemon.manage",
  "session.read",
  "session.write",
  "session.manage",
  "files.read",
  "files.write",
  "automation.manage",
];
// The provider apiKey in the fake model's config: a config secret OpenCode serves raw.
const CONFIG_SECRET = "hoorse-test-no-credential";
const STORED_SECRET = `s3-isolated-not-a-real-credential-${randomUUID()}`;

// Each failed shared-bridge call's fault cause, by request ID, so `call` below reports its own
// even while other calls run. With it goes the service's state, read when the call returns: CI keeps
// nothing else, as the isolated root goes on stop. Only the bridge's unavailable faults carry a
// cause; event stream (events.ts), delete guard (guard.ts), activation (activation.ts) and
// not-configured endpoint faults report none.
const faults = new Map<string, OpenCodeFault["cause"]>();
beforeAll(async () => {
  service = await isolatedOpenCode();
  bridge = new OpenCodeBridge({
    serviceFile: service.serviceFile,
    controlFolder: join(service.root, "control"),
    onFault: (fault, { requestId }) => {
      faults.set(requestId, fault.cause);
    },
  });
});
afterAll(async () => {
  await bridge?.close();
  await service?.close();
});

async function call(
  request: Omit<OpenCodeCallRequest, "type" | "requestId">,
  permissions: readonly OpenCodePermission[] = OWNER,
) {
  const requestId = randomUUID();
  const response = await bridge.call(permissions, {
    type: "opencode.call.request",
    requestId,
    ...request,
  });
  const cause = faults.get(requestId);
  faults.delete(requestId);
  if (response.payload.error?.code === "opencode_unavailable")
    console.error(
      `Shared OpenCode unavailable to ${request.method} ${request.path}: ${JSON.stringify({
        cause,
        service: await service.diagnose(),
      })}`,
    );
  return response;
}
function native(path: string, init: RequestInit = {}) {
  return fetch(`${service.url}${path}`, {
    ...init,
    headers: { ...service.headers, "content-type": "application/json", ...init.headers },
  });
}
function json<T>(response: Awaited<ReturnType<typeof call>>): T {
  expect(response.payload.error).toBeNull();
  if (response.payload.body.encoding !== "json") throw new Error("Expected a JSON body");
  return response.payload.body.data as T;
}
function messageID() {
  return `msg_${Date.now().toString(16).padStart(12, "0")}${randomUUID().replaceAll("-", "")}`;
}
async function createSession(title: string) {
  const created = await call({
    method: "POST",
    path: "/api/session",
    body: { title, location: { directory: service.directory } },
  });
  return json<{ data: { id: string } }>(created).data.id;
}

type Message = OpenCodeOutbound;
function eventsOf(messages: Message[]): OpenCodeNativeEvent[] {
  return messages.flatMap((message) =>
    message.type === "opencode.event" ? message.payload.events : [],
  );
}
function sessionOf(event: OpenCodeNativeEvent) {
  return (event.data as { sessionID?: string }).sessionID;
}
async function subscribe(
  connectionID: string,
  demand: {
    discovery?: boolean;
    folders?: string[];
    sessions?: string[];
    resume?: OpenCodeReplayCursor;
    replayDemand?: { discovery: boolean; folders: string[]; sessions: string[] };
  },
  through: OpenCodeBridge = bridge,
) {
  const messages: Message[] = [];
  await through.handle({
    connectionID,
    permissions: OWNER,
    message: {
      type: "opencode.events.subscribe.request",
      requestId: connectionID,
      discovery: demand.discovery ?? false,
      folders: demand.folders ?? [],
      sessions: demand.sessions ?? [],
      ...(demand.resume ? { resume: demand.resume } : {}),
      ...(demand.replayDemand ? { replayDemand: demand.replayDemand } : {}),
    },
    send: (message) => {
      messages.push(message);
    },
  });
  expect(messages[0]).toMatchObject({
    type: "opencode.events.subscribe.response",
    payload: { error: null },
  });
  return messages;
}
function started(messages: Message[]) {
  const response = messages[0];
  if (response?.type !== "opencode.events.subscribe.response") throw new Error("no response");
  return response.payload;
}

test("the route table lists only served operations and every other one fails closed", async () => {
  const document = (await native("/openapi.json").then((response) => response.json())) as {
    paths: Record<string, Record<string, unknown>>;
  };
  const served = Object.entries(document.paths)
    .flatMap(([path, operations]) =>
      Object.keys(operations)
        .filter((method) => ["get", "post", "put", "patch", "delete"].includes(method))
        .map((method) => `${method.toUpperCase()} ${path}`),
    )
    .sort();
  const allowed = openCodeRoutes.map((route) => `${route.method} ${route.path}`);
  expect(served.length).toBeGreaterThan(150);
  expect(served).toEqual(expect.arrayContaining(allowed));
  // A new native route that fits an allowed `{parameter}` template would be forwarded as that route.
  for (const operation of served.filter((entry) => !allowed.includes(entry))) {
    const [method, path] = operation.split(" ") as [OpenCodeCallRequest["method"], string];
    const refused = await call({ method, path: path.replace(/\{[^}]+\}|\*$/g, "x") });
    expect([operation, refused.payload.error?.code]).toEqual([operation, "not_allowed"]);
  }
});

test("an allowed native call round trips without changing its JSON", async () => {
  const id = `ses_${randomUUID().replaceAll("-", "")}`;
  const created = await call({
    method: "POST",
    path: "/api/session",
    body: { id, title: "from Hoorse", location: { directory: service.directory } },
  });
  expect(created.payload.status).toBe(200);
  const fetched = await call({ method: "GET", path: `/api/session/${id}` });
  const direct = await native(`/api/session/${id}`).then((response) => response.json());
  expect(json(fetched)).toEqual(direct);
  expect(json<{ data: { title: string } }>(fetched).data.title).toBe("from Hoorse");
});

test("the daemon's SDK client reads through the bridge with OpenCode's own answers", async () => {
  const id = await createSession("read by the daemon");
  const opencode = bridgeClient(bridge, ["daemon.read", "session.read"]);
  expect((await opencode.session.get({ sessionID: id })).id).toBe(id);
  const page = await opencode.session.list({ archived: false, limit: 200 });
  expect(page.data.map((session) => session.id)).toContain(id);
  expect(
    (await opencode.message.list({ sessionID: id, type: "idle", order: "desc", limit: 1 })).data,
  ).toEqual([]);
  // A folder-scoped read sends `location[directory]`, the key the bridge's folder check reads.
  const permissions = await opencode.permission.request.list({
    location: { directory: service.directory },
  });
  expect(permissions.data).toEqual([]);
  // A POST carries its JSON body through the adapter. The plugin RPCs push sends this way are
  // answered by a real plugin in push.e2e; this file's shared OpenCode runs without it.
  const created = await bridgeClient(bridge, OWNER).session.create({
    title: "created by the daemon",
    location: { directory: service.directory },
  });
  expect((await opencode.session.get({ sessionID: created.id })).title).toBe(
    "created by the daemon",
  );
  const missing = await opencode.session.get({ sessionID: "ses_missing" }).catch((e: unknown) => e);
  expect(isSessionNotFoundError(missing) && missing.sessionID).toBe("ses_missing");
  // A bridge refusal never reaches OpenCode; the SDK reports it as a transport failure.
  const refused = await bridgeClient(bridge, [])
    .session.get({ sessionID: id })
    .catch((e: unknown) => e);
  expect(refused).toBeInstanceOf(ClientError);
});

// OpenCode 2.4.3 added these. Hoorse reads no flags, and the browser tunnel and space sync are
// OpenCode's own features: an owner's call still never reaches them.
test("OpenCode 2.4.3's experimental flag, browser and space routes are refused", async () => {
  const attempts = [
    { method: "GET" as const, path: "/api/experimental/flag" },
    { method: "GET" as const, path: "/api/experimental/browser/tunnel" },
    ...["write", "sync", "subscribe", "unsubscribe", "reset"].map((operation) => ({
      method: "POST" as const,
      path: `/api/experimental/space/${operation}`,
      body: {},
    })),
  ];
  for (const attempt of attempts) {
    const reply = await call(attempt);
    expect({ path: attempt.path, code: reply.payload.error?.code }).toEqual({
      path: attempt.path,
      code: "not_allowed",
    });
  }
});

test("no stored credential or config secret reaches a client through calls or events", async () => {
  const discovery = await subscribe("secrets", {
    discovery: true,
    folders: [service.directory],
  });
  const stored = await native("/api/credential", {
    method: "POST",
    body: JSON.stringify({
      integrationID: "s3-isolated",
      value: { type: "key", key: STORED_SECRET },
    }),
  });
  expect(stored.status).toBe(200);
  await awaitLocationActivation(service);
  // Both are real leak vectors natively.
  expect(await native("/api/credential").then((response) => response.text())).toContain(
    STORED_SECRET,
  );
  const providers = await native(
    `/api/provider?location%5Bdirectory%5D=${encodeURIComponent(service.directory)}`,
  ).then((response) => response.text());
  expect(providers).toContain(CONFIG_SECRET);

  const location = { "location[directory]": service.directory };
  const refused = [
    { path: "/api/credential" },
    { path: "/api/config", query: location },
    { path: "/api/provider", query: location },
    { path: "/api/provider/hoorse-test", query: location },
    { path: "/api/model", query: location },
    { path: "/api/model/default", query: location },
    { path: "/api/agent", query: location },
    { path: "/api/plugin", query: location },
    { path: "/api/plugin/gui", query: { ...location, id: "x" } },
    { path: "/auth/connect/x" },
  ];
  for (const attempt of refused) {
    const reply = await call({ method: "GET", ...attempt });
    expect({ path: attempt.path, code: reply.payload.error?.code }).toEqual({
      path: attempt.path,
      code: "not_allowed",
    });
  }
  const allowed = [
    { path: "/api/info" },
    { path: "/api/location", query: location },
    { path: "/api/session" },
    { path: "/api/session/active" },
    { path: "/api/project" },
    { path: "/api/permission/saved" },
    { path: "/api/form", query: location },
    { path: "/api/permission/request", query: location },
    { path: "/api/integration", query: location },
    { path: "/api/integration/s3-isolated", query: location },
    { path: "/api/mcp", query: location },
    { path: "/api/command", query: location },
    { path: "/api/skill", query: location },
    { path: "/api/config/shell" },
    { path: "/api/fs/list", query: location },
  ];
  const replies: unknown[] = [];
  for (const attempt of allowed) {
    const reply = await call({ method: "GET", ...attempt });
    expect({ path: attempt.path, error: reply.payload.error }).toEqual({
      path: attempt.path,
      error: null,
    });
    replies.push(reply);
  }
  await createSession("secret barrier");
  await waitFor(() =>
    expect(eventsOf(discovery).some((event) => event.type === "session.created")).toBe(true),
  );
  const everything = JSON.stringify([replies, discovery]);
  expect(everything).not.toContain(STORED_SECRET);
  expect(everything).not.toContain(CONFIG_SECRET);
  expect(everything).not.toContain(service.password);
  bridge.detach("secrets");
});

test("event fan-out follows demand: discovery sees status, only the viewer sees content", async () => {
  const sessionID = await createSession("watched");
  const discovery = await subscribe("discovery", { discovery: true });
  const folder = await subscribe("folder", { folders: [service.directory] });
  const viewer = await subscribe("viewer", { sessions: [sessionID] });
  const prompted = await call({
    method: "POST",
    path: `/api/session/${sessionID}/prompt`,
    body: { id: messageID(), text: "Reply with the fixture text" },
  });
  expect(prompted.payload.error).toBeNull();
  const finished = (messages: Message[]) =>
    eventsOf(messages).some(
      (event) => event.type === "session.execution.succeeded" && sessionOf(event) === sessionID,
    );
  await waitFor(() => expect(finished(viewer)).toBe(true), { timeout: 20_000 });
  await waitFor(() => expect(finished(discovery)).toBe(true), { timeout: 20_000 });
  const viewerTypes = new Set(eventsOf(viewer).map((event) => event.type));
  expect(viewerTypes.has("session.text.delta")).toBe(true);
  expect(viewerTypes.has("session.execution.started")).toBe(true);
  expect(eventsOf(viewer).every((event) => sessionOf(event) === sessionID)).toBe(true);
  const discoveryTypes = new Set(eventsOf(discovery).map((event) => event.type));
  expect(discoveryTypes.has("session.execution.started")).toBe(true);
  for (const content of ["session.text.delta", "session.text.ended", "session.step.started"])
    expect(discoveryTypes.has(content)).toBe(false);
  expect(eventsOf(folder).filter((event) => event.type.startsWith("session."))).toEqual([]);
  const snapshot = await call({ method: "GET", path: `/api/session/${sessionID}/message` });
  expect(JSON.stringify(json(snapshot))).toContain("fixture model reply");
  for (const id of ["discovery", "folder", "viewer"]) bridge.detach(id);
});

test("an app away for a whole turn resumes with exactly the events a steady app got, per demand", async () => {
  const sessionID = await createSession("resumed");
  const viewer = { discovery: true, sessions: [sessionID] };
  const steady = await subscribe("steady-viewer", viewer);
  const steadyDiscovery = await subscribe("steady-discovery", { discovery: true });
  const away = await subscribe("away", viewer);
  const cursor = started(away).stream!.cursor!;
  bridge.detach("away");
  const prompted = await call({
    method: "POST",
    path: `/api/session/${sessionID}/prompt`,
    body: { id: messageID(), text: "Reply with the fixture text" },
  });
  expect(prompted.payload.error).toBeNull();
  const finished = (messages: Message[]) =>
    eventsOf(messages).some(
      (event) => event.type === "session.execution.succeeded" && sessionOf(event) === sessionID,
    );
  await waitFor(() => expect(finished(steady)).toBe(true), { timeout: 20_000 });
  await waitFor(() => expect(finished(steadyDiscovery)).toBe(true), { timeout: 20_000 });

  const back = await subscribe("away", { ...viewer, resume: cursor });
  expect(started(back).replayed).toBe(true);
  const discovery = await subscribe("away-discovery", { discovery: true, resume: cursor });
  expect(started(discovery).replayed).toBe(true);
  await waitFor(() => expect(eventsOf(back)).toEqual(eventsOf(steady)), { timeout: 10_000 });
  await waitFor(() => expect(eventsOf(discovery)).toEqual(eventsOf(steadyDiscovery)));
  const types = new Set(eventsOf(back).map((event) => event.type));
  expect(types.has("session.text.delta")).toBe(true);
  expect(eventsOf(discovery).some((event) => event.type === "session.text.delta")).toBe(false);
  for (const id of ["steady-viewer", "steady-discovery", "away", "away-discovery"])
    bridge.detach(id);
});

test("a demand widened under a live subscription replays the demand it had and delivers the added session live, through a reply", async () => {
  const [a, b, c] = await Promise.all(["widen a", "widen b", "widen c"].map(createSession));
  const ofSession = (messages: Message[], id: string) =>
    eventsOf(messages).filter((event) => sessionOf(event) === id);
  const finished = (messages: Message[], id: string) =>
    eventsOf(messages).some(
      (event) => event.type === "session.execution.succeeded" && sessionOf(event) === id,
    );
  const prompt = (id: string) =>
    call({
      method: "POST",
      path: `/api/session/${id}/prompt`,
      body: { id: messageID(), text: "Reply with the fixture text" },
    });
  // What a subscriber that had every session from the start saw: the whole sequence to compare with.
  const steady = await subscribe("widen-steady", { discovery: true, sessions: [a, b, c] });
  const app = await subscribe("widen-app", { sessions: [a] });
  const cursor = started(app).stream!.cursor!;

  // b answers while this app does not follow it; the cursor predates both turns.
  await prompt(b);
  await prompt(a);
  await waitFor(() => expect(finished(steady, a) && finished(steady, b)).toBe(true), {
    timeout: 20_000,
  });
  await waitFor(() => expect(finished(app, a)).toBe(true), { timeout: 20_000 });
  const lastCursor = (messages: Message[]) => {
    const last = messages.findLast((message) => message.type === "opencode.event");
    if (last?.type !== "opencode.event" || !last.payload.cursor) throw new Error("no cursor");
    return last.payload.cursor;
  };

  // The widening resumes what it had, and b starts at the response: none of b's earlier turn.
  const widened = await subscribe("widen-app", {
    sessions: [a, b],
    resume: cursor,
    replayDemand: { discovery: false, folders: [], sessions: [a] },
  });
  expect(started(widened)).toMatchObject({ replayed: true, replayedEvents: expect.any(Number) });
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(ofSession(widened, b)).toEqual([]);

  // A reply that is running while the demand widens again: c is read after the response, so the
  // events it delivers are the end of that reply, in order, each once.
  const prompted = prompt(c);
  const wider = await subscribe("widen-app", {
    discovery: true,
    sessions: [a, b, c],
    resume: lastCursor(
      widened.some((message) => message.type === "opencode.event") ? widened : app,
    ),
    replayDemand: { discovery: true, folders: [], sessions: [a, b] },
  });
  await prompted;
  expect(started(wider)).toMatchObject({ replayed: true });
  await waitFor(() => expect(finished(wider, c)).toBe(true), { timeout: 20_000 });
  await waitFor(() => expect(finished(steady, c)).toBe(true), { timeout: 20_000 });
  const all = ofSession(steady, c);
  const tail = ofSession(wider, c);
  expect(tail.length).toBeGreaterThan(0);
  expect(tail).toEqual(all.slice(all.length - tail.length));
  // And a read after the response tells the same reply the events end.
  const snapshot = await call({ method: "GET", path: `/api/session/${c}/message` });
  expect(JSON.stringify(json(snapshot))).toContain("fixture model reply");
  for (const id of ["widen-steady", "widen-app"]) bridge.detach(id);
});

test("an app away longer than the retained suffix gets a reset and its snapshots match native", async () => {
  const short = new OpenCodeBridge({
    serviceFile: service.serviceFile,
    controlFolder: join(service.root, "control"),
    replayEvents: 5,
  });
  try {
    const sessionID = await createSession("past the window");
    // The new bridge's own stream connects on its own schedule.
    let warm: Message[] = [];
    await waitFor(async () => {
      warm = await subscribe("warm", { discovery: true }, short);
      expect(started(warm).stream?.cursor).not.toBeNull();
    });
    const cursor = started(warm).stream!.cursor!;
    short.detach("warm");
    const steady = await subscribe("steady", { sessions: [sessionID] });
    const prompted = await call({
      method: "POST",
      path: `/api/session/${sessionID}/prompt`,
      body: { id: messageID(), text: "Reply with the fixture text" },
    });
    expect(prompted.payload.error).toBeNull();
    await waitFor(
      () =>
        expect(eventsOf(steady).some((event) => event.type === "session.execution.succeeded")).toBe(
          true,
        ),
      { timeout: 20_000 },
    );
    expect(eventsOf(steady).length).toBeGreaterThan(5);
    const back = await subscribe("warm", { sessions: [sessionID], resume: cursor }, short);
    expect(started(back)).toMatchObject({
      replayed: false,
      stream: { cursor: { epoch: cursor.epoch } },
    });
    expect(started(back).stream!.cursor!.lastEventId).toBeGreaterThan(cursor.lastEventId + 5);
    // The repair: the session's messages through the daemon match native.
    const snapshot = await call({ method: "GET", path: `/api/session/${sessionID}/message` });
    const direct = await native(`/api/session/${sessionID}/message`).then((response) =>
      response.json(),
    );
    expect(json(snapshot)).toEqual(direct);
    bridge.detach("steady");
  } finally {
    await short.close();
  }
}, 40_000);

test("a typed form answer reaches the session's viewer; discovery only learns it settled", async () => {
  const typed = `typed-${randomUUID()}`;
  const sessionID = await createSession("form");
  const discovery = await subscribe("form-discovery", { discovery: true });
  const viewer = await subscribe("form-viewer", { sessions: [sessionID] });
  const created = await native(`/api/session/${sessionID}/form`, {
    method: "POST",
    body: JSON.stringify({ title: "Token?", fields: [{ key: "token", type: "string" }] }),
  });
  expect(created.status).toBe(200);
  const formID = ((await created.json()) as { data: { id: string } }).data.id;
  const reply = await call({
    method: "POST",
    path: `/api/session/${sessionID}/form/${formID}/reply`,
    body: { answer: { token: typed } },
  });
  expect(reply.payload.error).toBeNull();
  const replied = (messages: Message[]) =>
    eventsOf(messages).find((event) => event.type === "form.replied");
  await waitFor(() => expect(replied(viewer)).toBeDefined(), { timeout: 10_000 });
  await waitFor(() => expect(replied(discovery)).toBeDefined(), { timeout: 10_000 });
  expect(replied(viewer)!.data).toEqual({ id: formID, sessionID, answer: { token: typed } });
  expect(replied(discovery)!.data).toEqual({ id: formID, sessionID });
  expect(JSON.stringify(discovery)).not.toContain(typed);
  bridge.detach("form-discovery");
  bridge.detach("form-viewer");
});

test("an OpenCode restart keeps the app subscription: gaps, then snapshots match native", async () => {
  // The daemon connects to OpenCode in the background. A restart before that first connection has
  // no stream to lose, so no `upstream_down` follows: wait until a subscription is admitted on a
  // connected stream, as an app's is.
  await waitFor(
    async () => {
      const ready = await subscribe("restart-ready", { discovery: true });
      bridge.detach("restart-ready");
      expect(started(ready).stream?.cursor).toBeTruthy();
    },
    { timeout: 10_000 },
  );
  const messages = await subscribe("restart", { discovery: true });
  const before = started(messages).stream!.cursor!;
  await service.restart();
  await waitFor(
    () =>
      expect(
        messages.flatMap((message) =>
          message.type === "opencode.events.gap" ? [message.payload.reason] : [],
        ),
      ).toEqual(["upstream_down", "upstream_reconnect"]),
    { timeout: 15_000 },
  );
  const sessionID = await createSession("after restart");
  await waitFor(() =>
    expect(eventsOf(messages).some((event) => sessionOf(event) === sessionID)).toBe(true),
  );
  const snapshot = await call({ method: "GET", path: "/api/session" });
  const direct = await native("/api/session").then((response) => response.json());
  expect(json(snapshot)).toEqual(direct);
  // The new service's stream is a new epoch: a cursor from before it can only reset.
  const resumed = await subscribe("restart-resume", { discovery: true, resume: before });
  expect(started(resumed)).toMatchObject({ replayed: false });
  expect(started(resumed).stream!.cursor!.epoch).not.toBe(before.epoch);
  bridge.detach("restart");
  bridge.detach("restart-resume");
});

test("a session from a plain `opencode run --server` appears and streams to its viewer", async () => {
  const discovery = await subscribe("cli", { discovery: true });
  const run = service.run([
    "run",
    "--server",
    service.url,
    "--model",
    "hoorse-test/scripted",
    "--title",
    "plain CLI",
    "Reply with the fixture text",
  ]);
  await waitFor(
    () => expect(eventsOf(discovery).some((event) => event.type === "session.created")).toBe(true),
    { timeout: 15_000 },
  );
  const created = eventsOf(discovery).find((event) => event.type === "session.created")!;
  const sessionID = sessionOf(created)!;
  const result = await run;
  // The CLI's own output names why it exited (for example an exhausted fake-model script).
  expect(result.code, result.output).toBe(0);
  // The CLI can exit before the batched status event reaches the app.
  await waitFor(() =>
    expect(
      eventsOf(discovery).some(
        (event) => event.type === "session.execution.succeeded" && sessionOf(event) === sessionID,
      ),
    ).toBe(true),
  );
  const snapshot = await call({ method: "GET", path: `/api/session/${sessionID}/message` });
  const direct = await native(`/api/session/${sessionID}/message`).then((response) =>
    response.json(),
  );
  expect(json(snapshot)).toEqual(direct);
  expect(JSON.stringify(direct)).toContain("fixture model reply");
  expect(eventsOf(discovery).some((event) => event.type === "session.text.delta")).toBe(false);
  bridge.detach("cli");
});

test("files keep bytes, Range, validators and native errors", async () => {
  const bytes = Buffer.from([0, 255, 128, 1, 2, 3, 4, 10]);
  await writeFile(join(service.directory, "sample.bin"), bytes);
  const read = {
    method: "GET" as const,
    path: "/api/fs/read/sample.bin",
    query: { "location[directory]": service.directory },
  };
  const partial = await call({ ...read, headers: { range: "bytes=1-4" } });
  expect(partial.payload.status).toBe(206);
  expect(partial.payload.body).toEqual({
    encoding: "base64",
    data: Buffer.from([255, 128, 1, 2]).toString("base64"),
  });
  expect(partial.payload.headers["content-range"]).toBe("bytes 1-4/8");
  const cached = await call({
    ...read,
    headers: { "if-none-match": partial.payload.headers.etag! },
  });
  expect(cached.payload.status).toBe(304);
  expect(cached.payload.body).toEqual({ encoding: "empty" });
  const unsatisfiable = await call({ ...read, headers: { range: "bytes=100-" } });
  expect(unsatisfiable.payload.status).toBe(416);
  const missing = await call({ method: "GET", path: "/api/session/ses_missing" });
  expect(missing.payload.status).toBe(404);
  expect(missing.payload.error).toBeNull();
});

test("file routes refuse OpenCode's private files, symlinks out and encoded traversal", async () => {
  await symlink(service.serviceFile, join(service.directory, "private-link"));
  await writeFile(join(service.directory, "credential"), "not a credential");
  const location = { "location[directory]": service.directory };
  for (const path of [
    "/api/fs/read/private-link",
    "/api/fs/read/a%2Fb%2Fc/%2e%2e/%2e%2e/%2e%2e/credential",
  ]) {
    const reply = await call({ method: "GET", path, query: location });
    expect(reply.payload.error).not.toBeNull();
    expect(reply.payload.status).toBe(0);
    expect(JSON.stringify(reply)).not.toContain(service.password);
  }
  const outside = await call({
    method: "GET",
    path: "/api/fs/list",
    query: { ...location, path: ".." },
  });
  expect(outside.payload.error?.code).toBe("permission_denied");
});

// Folder search is native: Files filter and file links read it through nativeFolderFind.
test("folder search is OpenCode's fs.find: relative rows, .gitignore respected, files.read required", async () => {
  const folder = join(service.directory, "find-contract");
  await mkdir(join(folder, "src", "nested"), { recursive: true });
  await mkdir(join(folder, "ignored"), { recursive: true });
  await writeFile(join(folder, "src", "nested", "needle-file.ts"), "");
  await writeFile(join(folder, "ignored", "needle-ignored.ts"), "");
  await writeFile(join(folder, ".gitignore"), "ignored/\n");
  await git(folder, "init", "-q");
  const find = nativeFolderFind(bridge, () => OWNER);
  const rows = await find({ directory: folder, query: "needle", limit: 20 });
  expect(rows).toContainEqual({ path: "src/nested/needle-file.ts", type: "file" });
  expect(rows.map((row) => row.path)).not.toContain("ignored/needle-ignored.ts");
  const directories = await find({
    directory: folder,
    query: "nested",
    type: "directory",
    limit: 5,
  });
  expect(directories[0]).toEqual({ path: "src/nested/", type: "directory" });
  await expect(
    nativeFolderFind(bridge, () => ["daemon.read", "session.read"])({
      directory: folder,
      query: "needle",
      limit: 5,
    }),
  ).rejects.toThrow();
});

// The Files tree lists folders with OpenCode's fs.list, read through nativeFolderList.
test("the Files tree lists with OpenCode's fs.list: confined, symlinks inside added back, files.read required", async () => {
  const root = join(service.directory, "list-contract");
  const folder = join(root, "folder");
  await mkdir(join(folder, "..drafts"), { recursive: true });
  await mkdir(join(folder, ".hidden"));
  await mkdir(join(folder, "~"));
  await writeFile(join(folder, "~", "notes.md"), "");
  await mkdir(join(root, "sibling"));
  await writeFile(join(folder, "..drafts", "notes.txt"), "");
  await writeFile(join(folder, "CLAUDE.md"), "");
  await writeFile(join(folder, ".gitignore"), "..drafts/\n");
  await symlink("CLAUDE.md", join(folder, "AGENTS.md"));
  await symlink(join(root, "sibling"), join(folder, "outside-link"));
  await git(folder, "init", "-q");
  const list = nativeFolderList(bridge, () => OWNER);
  const kinds = async (path: string) =>
    Object.fromEntries(
      (await listFolderDirectory(list, folder, path)).entries.map((entry) => [
        entry.path,
        entry.kind,
      ]),
    );

  // Hidden and Git-ignored entries are listed; the app decides what to show.
  expect(await kinds(".")).toEqual({
    "..drafts": "directory",
    ".git": "directory",
    ".hidden": "directory",
    ".gitignore": "file",
    "AGENTS.md": "file",
    "CLAUDE.md": "file",
    "~": "directory",
  });
  // A child literally named "~" is the folder's, not the home folder; the app escapes it as "./~".
  expect(await kinds("./~")).toEqual({ "~/notes.md": "file" });
  expect(await kinds("..drafts")).toEqual({ "..drafts/notes.txt": "file" });
  // A file link asks for a listing to learn whether its target is a folder.
  await expect(listFolderDirectory(list, folder, "CLAUDE.md")).rejects.toMatchObject({
    code: "not_a_directory",
  });
  await expect(listFolderDirectory(list, folder, "..drafts/missing")).rejects.toMatchObject({
    code: "not_found",
  });
  for (const path of ["..", "../sibling", join(root, "sibling"), "outside-link"])
    await expect(listFolderDirectory(list, folder, path)).rejects.toThrow(
      "OpenCode operation is not authorized",
    );
  await expect(
    listFolderDirectory(
      nativeFolderList(bridge, () => ["daemon.read", "session.read"]),
      folder,
      ".",
    ),
  ).rejects.toThrow();
});

async function git(cwd: string, ...args: string[]) {
  const child = Bun.spawn(
    [
      "git",
      "-c",
      "user.name=s3",
      "-c",
      "user.email=s3@example.invalid",
      "-c",
      "core.hooksPath=/dev/null",
      ...args,
    ],
    {
      cwd,
      env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
      stdout: "ignore",
      stderr: "pipe",
    },
  );
  if ((await child.exited) !== 0) throw new Error(await new Response(child.stderr).text());
}

// The app's folder identity is the native Location (app/src/folders/use-folder-identity.ts): it
// keeps the spelling it was given, and its project names the checkout's physical root, which the
// control-folder filter compares with project paths. Native has no physical path of a subfolder.
test("location.get keeps a symlinked folder's spelling and names its physical checkout root", async () => {
  const root = join(service.root, "location-identity");
  const folder = join(root, "repo");
  await mkdir(join(folder, "pkg"), { recursive: true });
  await git(folder, "init", "-q");
  const alias = join(root, "alias");
  await symlink(folder, alias);
  const physical = await realpath(folder);
  const read = async (directory: string) =>
    json<{ directory: string; project: { id: string; directory: string } }>(
      await call({
        method: "GET",
        path: "/api/location",
        query: { "location[directory]": directory },
      }),
    );
  const direct = await read(folder);
  expect(direct).toMatchObject({ directory: folder, project: { directory: physical } });
  for (const directory of [alias, join(alias, "pkg"), join(folder, "pkg")])
    expect(await read(directory)).toMatchObject({
      directory,
      project: { id: direct.project.id, directory: physical },
    });
  const missing = await call({
    method: "GET",
    path: "/api/location",
    query: { "location[directory]": join(root, "missing") },
  });
  expect(missing.payload.error && isOpenCodeFolderMissing(missing.payload.error)).toBe(true);
});
test("a working-copy diff withholds the patch of a changed opencode.jsonc", async () => {
  const repo = join(service.directory, "repo");
  await mkdir(join(repo, "src"), { recursive: true });
  await writeFile(join(repo, "opencode.jsonc"), "{}\n");
  await writeFile(join(repo, "src/app.ts"), "export const ok = 1;\n");
  await git(repo, "init", "-q");
  await git(repo, "add", ".");
  await git(repo, "commit", "-q", "-m", "init");
  const key = `sk-literal-${randomUUID()}`;
  await writeFile(
    join(repo, "opencode.jsonc"),
    `{ "provider": { "x": { "apiKey": "${key}" } } }\n`,
  );
  await writeFile(join(repo, "src/app.ts"), "export const ok = 2;\n");
  // The folder's Location detects its VCS as it boots; the first diff can come back empty.
  await waitFor(
    async () => {
      const direct = await native(
        `/api/vcs/diff?mode=working&location%5Bdirectory%5D=${encodeURIComponent(repo)}`,
      ).then((response) => response.text());
      expect(direct).toContain(key);
    },
    { timeout: 10_000, interval: 100 },
  );
  const reply = await call({
    method: "GET",
    path: "/api/vcs/diff",
    query: { "location[directory]": repo, mode: "working" },
  });
  const rows = json<{ data: { file: string; patch: string; additions: number }[] }>(reply).data;
  const byFile = Object.fromEntries(rows.map((row) => [row.file, row]));
  expect(byFile["opencode.jsonc"]).toMatchObject({ patch: "", additions: 1 });
  expect(byFile["src/app.ts"]!.patch).toContain("export const ok = 2;");
  expect(JSON.stringify(reply)).not.toContain(key);
});

test("an encoded well-known integration ID reaches OpenCode's integration lookup", async () => {
  const id = "https://example.invalid";
  const path = `/api/integration/${encodeURIComponent(id)}`;
  const query = { "location[directory]": service.directory };
  const direct = await native(
    `${path}?location%5Bdirectory%5D=${encodeURIComponent(service.directory)}`,
  );
  const reply = await call({ method: "GET", path, query });
  expect(reply.payload.error).toBeNull();
  expect(reply.payload.status).toBe(direct.status);
  expect(reply.payload.body).toEqual({ encoding: "json", data: await direct.json() });
  // OpenCode's integration handler, not a route miss, answered for the decoded ID.
  expect(reply.payload.body).toMatchObject({
    data: { _tag: "IntegrationNotFoundError", integrationID: id },
  });
});

test("referenced media keeps bytes and validators", async () => {
  const media = Buffer.from("%PDF-1.4\nS3 binary media fixture\n%%EOF\n");
  const sessionID = await createSession("media");
  const admitted = await call({
    method: "POST",
    path: `/api/session/${sessionID}/prompt`,
    body: {
      id: messageID(),
      text: "media",
      files: [{ uri: `data:application/pdf;base64,${media.toString("base64")}` }],
      resume: false,
    },
  });
  expect(admitted.payload.status).toBe(200);
  const hash = createHash("sha256").update(media).digest("hex");
  const reply = await call({ method: "GET", path: `/api/experimental/media/${hash}` });
  expect(reply.payload.status).toBe(200);
  expect(reply.payload.body).toEqual({ encoding: "base64", data: media.toString("base64") });
  const cached = await call({
    method: "GET",
    path: `/api/experimental/media/${hash}`,
    headers: { "if-none-match": reply.payload.headers.etag! },
  });
  expect(cached.payload.status).toBe(304);
});

test("a missing stored blob passes through as a native 404", async () => {
  const id = "blob_000000000000Fixture0000000";
  const path = `/api/experimental/blob/${id}/content`;
  const reply = await call({ method: "GET", path, headers: { range: "bytes=0-1023" } });
  expect(reply.payload).toMatchObject({
    status: 404,
    error: null,
    body: { encoding: "json", data: { _tag: "BlobNotFoundError", blobID: id } },
  });
});

// OpenCode 2.4.4 answers a blob's info at its bare path and its bytes at /content, and added
// listing, upload and edits. Hoorse reads only the bytes, as it did through the bare path.
// 2.4.5 added machine file reads and Run now for automations, which Hoorse does not call.
test("a stored blob's bytes pass through, and OpenCode's blob catalog, machine routes and Run now are refused", async () => {
  const bytes = Buffer.from("S3 stored blob fixture\n");
  const stored = await native("/api/experimental/blob?name=fixture.txt", {
    method: "POST",
    headers: { "content-type": "application/octet-stream" },
    body: bytes,
  });
  expect(stored.status).toBe(200);
  const { id } = ((await stored.json()) as { data: { id: string } }).data;
  const content = await call({ method: "GET", path: `/api/experimental/blob/${id}/content` });
  expect(content.payload).toMatchObject({ status: 200, error: null });
  expect(content.payload.body).toEqual({ encoding: "base64", data: bytes.toString("base64") });
  const attempts = [
    { method: "GET" as const, path: "/api/experimental/blob" },
    { method: "POST" as const, path: "/api/experimental/blob", body: {} },
    { method: "GET" as const, path: `/api/experimental/blob/${id}` },
    { method: "PATCH" as const, path: `/api/experimental/blob/${id}`, body: { name: "renamed" } },
    { method: "DELETE" as const, path: `/api/experimental/blob/${id}` },
    { method: "POST" as const, path: "/api/experimental/machine/worker/update", body: {} },
    // OpenCode 2.4.5: machine file reads and Run now.
    { method: "POST" as const, path: "/api/experimental/machine/file/ticket", body: {} },
    { method: "GET" as const, path: "/api/experimental/machine/file/read" },
    { method: "GET" as const, path: "/api/experimental/machine/file/list" },
    { method: "POST" as const, path: "/api/experimental/automation/aut_fixture/run", body: {} },
  ];
  for (const attempt of attempts) {
    const reply = await call(attempt);
    expect({ path: attempt.path, code: reply.payload.error?.code }).toEqual({
      path: attempt.path,
      code: "not_allowed",
    });
  }
  // The refused edits never reached OpenCode.
  const info = await native(`/api/experimental/blob/${id}`);
  expect(((await info.json()) as { data: { name?: string } }).data.name).toBe("fixture.txt");
});

test("a booted daemon carries native calls through its admitted WebSocket", async () => {
  const daemon = await createTestHoorseDaemon({
    opencodeBridge: { serviceFile: service.serviceFile },
  });
  let socket: Awaited<ReturnType<typeof openSessionSocket>> | undefined;
  try {
    const opened = await openSessionSocket(daemon.port);
    socket = opened;
    opened.send({
      type: "opencode.call.request",
      requestId: "wire-info",
      method: "GET",
      path: "/api/info",
    });
    await waitFor(() =>
      expect(opened.messages.some((message) => message.type === "opencode.call.response")).toBe(
        true,
      ),
    );
    const response = opened.messages.find((message) => message.type === "opencode.call.response");
    const info = await native("/api/info").then((result) => result.json());
    expect(response).toMatchObject({
      type: "opencode.call.response",
      payload: {
        requestId: "wire-info",
        status: 200,
        error: null,
        body: { encoding: "json", data: { pid: info.pid, version: testOpenCodeVersion() } },
      },
    });
  } finally {
    await socket?.close();
    await daemon.close();
  }
}, 30_000);

test("the daemon UI registry exactly matches the composed plugin UI methods", async () => {
  const scoped = await isolatedOpenCode({
    plugins: [join(OPENCODE_IMPROVED_ROOT, "src/runtime/fixtures/rpc-probe")],
  });
  let daemon: Awaited<ReturnType<typeof createTestHoorseDaemon>> | undefined;
  let socket: Awaited<ReturnType<typeof openSessionSocket>> | undefined;
  try {
    const url = new URL("/api/rpc/opencode-improved/test.rpc.methods", scoped.url);
    url.searchParams.set("location[directory]", scoped.directory);
    let composed: string[] = [];
    await waitFor(
      async () => {
        const result = await fetch(url, {
          method: "POST",
          headers: { ...scoped.headers, "content-type": "application/json" },
          body: '{"input":null}',
        });
        expect(result.status).toBe(200);
        composed = (await result.json()).output;
      },
      { timeout: 10_000 },
    );
    const { openCodeRpcMethods } = await import("@hoorse/protocol/opencode-rpc-methods");
    const internal = new Set([
      "host.policy.get",
      "host.policy.set",
      "annotations.reconcile_side_chats",
      // The plugin's own lifecycle subscription calls it on its service; no client does.
      "claude.auto_resume.reconcile",
      // The OpenCode TUI reads these usage figures directly; Hoorse does not call this RPC.
      "usage.sidebar.get",
      // Terminal methods of an older plugin, if the pinned plugin still has them. The
      // daemon refuses them either way.
      "terminal.catalog.get",
      "terminal.catalog.list",
      "terminal.create",
      "terminal.remove",
      "terminal.rename",
      "terminal.shutdown.all",
      "terminal.catalog.invalidate",
      "terminal.reconcile_archive",
      "terminal.shutdown",
      // Codex methods of the pinned opencode-improved, which still composes them. The 0.9.0
      // daemon removed Codex and refuses them; they leave this set once the plugin's Codex
      // removal ships and the pin moves.
      "accounts.preferences.get",
      "accounts.preferences.set",
      "usage.codex.get",
      "usage.codex.refresh",
    ]);
    const ui = composed.filter((method) => !internal.has(method));
    expect(ui.sort()).toEqual(Object.keys(openCodeRpcMethods).sort());
    expect(openCodeRpcMethods).toMatchObject({
      "sessions.message_index": { permissions: ["session.read"], folder: "control" },
      "sessions.inspect_archive": { permissions: ["session.read"], folder: "control" },
      "sessions.archive": { permissions: ["session.write"], folder: "control" },
      "sessions.unarchive": { permissions: ["session.write"], folder: "control" },
      "annotations.apply": { permissions: ["session.write"], folder: "control" },
    });
    const controlFolder = join(scoped.root, "data/opencode-improved/control");
    daemon = await createTestHoorseDaemon({
      opencodeBridge: { serviceFile: scoped.serviceFile, controlFolder },
    });
    socket = await openSessionSocket(daemon.port);
    socket.send({
      type: "opencode.call.request",
      requestId: "catalog",
      method: "POST",
      path: "/api/rpc/opencode-improved/catalog.agent.list",
      query: { "location[directory]": scoped.directory },
      body: { input: {} },
    });
    // A cold location's plugins activate first; under load that can outlast the 1 s default.
    expect(
      (await socket.reply("opencode.call.response", "catalog", { timeout: 8_000 })).payload,
    ).toMatchObject({
      status: 200,
      error: null,
      body: { encoding: "json", data: { output: { location: { directory: scoped.directory } } } },
    });
    // Control-folder methods run in their own Location, still cold here. The bridge creates the
    // folder on its first call, which may not have happened yet.
    await mkdir(controlFolder, { recursive: true });
    await awaitLocationActivation({ client: scoped.client, directory: controlFolder });
    socket.send({
      type: "opencode.call.request",
      requestId: "hidden-projects",
      method: "POST",
      path: "/api/rpc/opencode-improved/projects.hidden.list",
      body: { input: null },
    });
    expect(
      (await socket.reply("opencode.call.response", "hidden-projects", { timeout: 8_000 })).payload,
    ).toMatchObject({
      status: 200,
      error: null,
      body: { encoding: "json", data: { output: { projectIDs: [], rev: 0 } } },
    });
    for (const method of [
      "host.policy.get",
      "host.policy.set",
      "terminal.catalog.invalidate",
      "terminal.reconcile_archive",
      "terminal.session.assert_mutable",
      "terminal.owner.get",
      "terminal.machine.ensure",
      "terminal.shutdown",
      "accounts.sign_in.native_pending",
      "usage.sidebar.get",
      // Removed in 0.8.12: delegation peers and worktree launch.
      "hosts.list",
      "worktree.create",
      "test.rpc.methods",
      "projects.unregistered",
    ]) {
      socket.send({
        type: "opencode.call.request",
        requestId: method,
        method: "POST",
        path: `/api/rpc/opencode-improved/${method}`,
        body: { input: {} },
      });
      expect((await socket.reply("opencode.call.response", method)).payload.error?.code).toBe(
        "not_allowed",
      );
    }
  } finally {
    await socket?.close();
    await daemon?.close();
    await scoped.close();
  }
}, 30_000);

const PLUGIN = OPENCODE_IMPROVED_ROOT;

test("UI archive admits readers and writers", async () => {
  const scoped = await isolatedOpenCode({ plugins: [PLUGIN] });
  const control = join(scoped.root, "data/opencode-improved/control");
  await mkdir(control, { recursive: true });
  const controlAlias = join(scoped.root, "control-link");
  await symlink(control, controlAlias);
  const { openCodeRpcMethods } = await import("@hoorse/protocol/opencode-rpc-methods");
  const archiveBridge = new OpenCodeBridge({
    serviceFile: scoped.serviceFile,
    controlFolder: controlAlias,
    rpcMethods: openCodeRpcMethods,
  });
  const archiveCall = (
    permissions: readonly OpenCodePermission[],
    method: string,
    input: Record<string, string>,
  ) =>
    archiveBridge.call(permissions, {
      type: "opencode.call.request",
      requestId: randomUUID(),
      method: "POST",
      path: `/api/rpc/opencode-improved/${method}`,
      body: { input },
    });
  try {
    const created = await archiveBridge.call(OWNER, {
      type: "opencode.call.request",
      requestId: randomUUID(),
      method: "POST",
      path: "/api/session",
      body: { location: { directory: scoped.directory } },
    });
    const sessionID = json<{ data: { id: string } }>(created).data.id;
    const inspected = json<{ output: { status: string; expectedTreeRevision: string } }>(
      await archiveCall(["session.read"], "sessions.inspect_archive", { sessionID }),
    ).output;
    expect(inspected.status).toBe("confirmation-required");
    const input = { sessionID, expectedTreeRevision: inspected.expectedTreeRevision };
    await archiveCall(["session.read"], "sessions.inspect_archive", input);
    const denied = await archiveCall(["session.read"], "sessions.archive", input);
    expect(denied.payload.error?.code).toBe("permission_denied");
    const nativeSessionResponse = await fetch(new URL(`/api/session/${sessionID}`, scoped.url), {
      headers: scoped.headers,
    });
    expect((await nativeSessionResponse.json()).data.time.archived).toBeUndefined();
    const archived = await archiveCall(["session.write"], "sessions.archive", input);
    expect(json<{ output: unknown }>(archived).output).toEqual({
      status: "archived",
      sessionIDs: [sessionID],
    });
    const deniedUnarchive = await archiveCall(["session.read"], "sessions.unarchive", {
      sessionID,
    });
    expect(deniedUnarchive.payload.error?.code).toBe("permission_denied");
    const stillArchived = await fetch(new URL(`/api/session/${sessionID}`, scoped.url), {
      headers: scoped.headers,
    });
    expect(typeof (await stillArchived.json()).data.time.archived).toBe("number");
    const unarchived = await archiveCall(["session.write"], "sessions.unarchive", { sessionID });
    expect(json<{ output: unknown }>(unarchived).output).toEqual({
      status: "unarchived",
      sessionID,
    });
    const nonexistent = sessionID.slice(0, -1) + (sessionID.endsWith("a") ? "b" : "a");
    const missing = await archiveCall(["session.read"], "sessions.inspect_archive", {
      sessionID: nonexistent,
    });
    expect(json<{ type: string; data: { code: string } }>(missing)).toMatchObject({
      type: "sessions.policy",
      data: { code: "not_found" },
    });
  } finally {
    await archiveBridge.close();
    await scoped.close();
  }
}, 60_000);

test("OpenCode 2.4.4 input to an archived session is refused before OpenCode admits it", async () => {
  const sessionID = await createSession("Archived by another client");
  const patched = await native(`/api/session/${sessionID}`, {
    method: "PATCH",
    body: JSON.stringify({ archived: true }),
  });
  expect(patched.ok).toBe(true);
  for (const attempt of [
    {
      method: "POST" as const,
      path: `/api/session/${sessionID}/prompt`,
      body: { id: messageID(), text: "A turn no one would see", resume: false },
    },
    { method: "POST" as const, path: `/api/session/${sessionID}/command`, body: { name: "init" } },
    {
      method: "POST" as const,
      path: `/api/experimental/session/${sessionID}/skill`,
      body: { id: "skill-creator", resume: false },
    },
    { method: "POST" as const, path: `/api/session/${sessionID}/compact`, body: {} },
  ]) {
    const refused = await call(attempt);
    expect({ path: attempt.path, error: refused.payload.error }).toEqual({
      path: attempt.path,
      error: {
        code: "session_archived",
        message: "This session is archived. Unarchive it to send.",
      },
    });
  }
  // OpenCode admitted nothing, and the session stayed archived.
  const inbox = await native(`/api/session/${sessionID}/inbox`).then((response) => response.json());
  expect(inbox.data).toEqual([]);
  const messages = await native(`/api/session/${sessionID}/message`).then((response) =>
    response.json(),
  );
  expect(messages.data).toEqual([]);
  const stored = await native(`/api/session/${sessionID}`).then((response) => response.json());
  expect(typeof stored.data.time.archived).toBe("number");
  // Restored, the same input is admitted.
  await native(`/api/session/${sessionID}`, {
    method: "PATCH",
    body: JSON.stringify({ archived: false }),
  });
  const admitted = await call({
    method: "POST",
    path: `/api/session/${sessionID}/prompt`,
    body: { id: messageID(), text: "A visible turn", resume: false },
  });
  expect(admitted.payload.error).toBeNull();
});

test("native session.remove recursively deletes archived descendants, not independent sessions", async () => {
  const root = await service.client.session.create({ title: "Cascade root" });
  const child = await service.client.session.create({ title: "Cascade child", parentID: root.id });
  const grandchild = await service.client.session.create({
    title: "Cascade archived grandchild",
    parentID: child.id,
  });
  const independent = await service.client.session.create({ title: "Independent root" });
  await service.client.session.prompt({ sessionID: root.id, text: "Fork boundary" });
  await service.client.experimental.session.wait({ sessionID: root.id });
  const fork = await service.client.session.fork({ sessionID: root.id });
  expect(fork.parentID).toBeUndefined();
  await service.client.session.update({ sessionID: grandchild.id, archived: true });
  await service.client.session.remove({ sessionID: root.id });
  for (const session of [root, child, grandchild])
    expect((await native(`/api/session/${session.id}`)).status).toBe(404);
  expect((await native(`/api/session/${independent.id}`)).status).toBe(200);
  expect((await native(`/api/session/${fork.id}`)).status).toBe(200);
  expect((await native(`/api/session/${root.id}`, { method: "DELETE" })).status).toBe(404);
});

test("an authorized daemon session delete does not need a plugin", async () => {
  const scoped = await isolatedOpenCode({ plugins: [] });
  const pluginlessBridge = new OpenCodeBridge({ serviceFile: scoped.serviceFile });
  try {
    const { id: sessionID } = await scoped.client.session.create({
      location: { directory: scoped.directory },
    });
    const remove = (permissions: readonly OpenCodePermission[]) =>
      pluginlessBridge.call(permissions, {
        type: "opencode.call.request",
        requestId: randomUUID(),
        method: "DELETE",
        path: `/api/session/${sessionID}`,
      });
    const denied = await remove(["session.write"]);
    expect(denied.payload.error?.code).toBe("permission_denied");
    const deleted = await remove(OWNER);
    expect(deleted.payload.error).toBeNull();
    expect(deleted.payload.status).toBeLessThan(300);
    expect(
      (await fetch(new URL(`/api/session/${sessionID}`, scoped.url), { headers: scoped.headers }))
        .status,
    ).toBe(404);
  } finally {
    await pluginlessBridge.close();
    await scoped.close();
  }
}, 60_000);

test("opencode-improved's config.changed reaches discovery from any folder; terminals.changed no longer does", async () => {
  // Stands in for opencode-improved's event declarations; `define` is the identity, so the
  // plugin needs no imports and can live outside the repo.
  const fixture = await mkdtemp(join(tmpdir(), "hoorse-plugin-events-"));
  await writeFile(join(fixture, "package.json"), '{"type":"module","exports":"./index.js"}');
  await writeFile(
    join(fixture, "index.js"),
    `const changed = { schema: { type: "object" } };
export default {
  id: "opencode-improved",
  async setup(ctx) {
    const registration = await ctx.rpc.register(
      {
        id: "opencode-improved",
        methods: {
          "test.emit": {
            input: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
            output: { type: "null" },
          },
        },
        events: { "terminals.changed": changed, "config.changed": changed, "mcp.changed": changed },
      },
      {
        "test.emit": async (input) => {
          await registration.events.emit(input.name, { sessionID: null });
          return null;
        },
      },
    );
  },
};
`,
  );
  const scoped = await isolatedOpenCode({ plugins: [fixture] });
  const events = new OpenCodeBridge({ serviceFile: scoped.serviceFile });
  try {
    const messages: OpenCodeOutbound[] = [];
    await events.handle({
      connectionID: "discovery",
      permissions: OWNER,
      message: {
        type: "opencode.events.subscribe.request",
        requestId: "discovery",
        discovery: true,
        folders: [],
        sessions: [],
      },
      send: (message) => {
        messages.push(message);
      },
    });
    expect(messages[0]).toMatchObject({ payload: { error: null } });
    // The test calls the plugin as the daemon does, after the folder's plugins activate.
    await awaitLocationActivation({ client: scoped.client, directory: scoped.directory });
    const emit = async (name: string) => {
      const url = new URL("/api/rpc/opencode-improved/test.emit", scoped.url);
      url.searchParams.set("location[directory]", scoped.directory);
      const response = await fetch(url, {
        method: "POST",
        headers: { ...scoped.headers, "content-type": "application/json" },
        body: JSON.stringify({ input: { name } }),
      });
      expect(response.status).toBe(200);
    };
    // In upstream order: folder events the discovery tier must not get, then a host-wide one.
    await emit("mcp.changed");
    await emit("terminals.changed");
    await emit("config.changed");
    const types = () => eventsOf(messages).map((event) => event.type);
    await waitFor(() => expect(types()).toContain("rpc.opencode-improved.config.changed"), {
      timeout: 10_000,
    });
    expect(types().filter((type) => type.startsWith("rpc."))).toEqual([
      "rpc.opencode-improved.config.changed",
    ]);
  } finally {
    await events.close();
    await scoped.close();
    await rm(fixture, { recursive: true, force: true });
  }
}, 60_000);

test("background shell controls admit native jobs and bounded output, and Stop requires write permission", async () => {
  const sessionID = await createSession("Background shell controls");
  const jobs = await call({
    method: "GET",
    path: "/api/experimental/job",
    query: { sessionID, kind: "shell", status: "running", descendants: "false" },
  });
  expect(jobs.payload.error).toBeNull();
  expect(jobs.payload.status).toBe(200);
  expect(json<{ data: unknown[] }>(jobs).data).toEqual([]);
  const query = { "location[directory]": service.directory };
  const spawned = await native(`/api/shell?${new URLSearchParams(query)}`, {
    method: "POST",
    body: JSON.stringify({
      command: "printf 'background-output-proof\\n'; sleep 30",
      timeout: 60000,
    }),
  });
  expect(spawned.status).toBe(200);
  const id = ((await spawned.json()) as { data: { id: string } }).data.id;
  try {
    const details = await call({ method: "GET", path: `/api/shell/${id}`, query }, [
      "session.read",
    ]);
    expect(details.payload.status).toBe(200);
    expect(
      json<{ data: { file: string; status: string; time: { started: number } } }>(details).data,
    ).toMatchObject({
      status: "running",
      file: expect.any(String),
      time: { started: expect.any(Number) },
    });
    const deniedDetails = await call({ method: "GET", path: `/api/shell/${id}`, query }, [
      "daemon.read",
    ]);
    expect(deniedDetails.payload.error?.code).toBe("permission_denied");
    const unscoped = await call({ method: "GET", path: `/api/shell/${id}` });
    expect(unscoped.payload.error?.code).toBe("bad_request");
    await waitFor(
      async () => {
        const output = await call({
          method: "GET",
          path: `/api/shell/${id}/output`,
          query: { ...query, cursor: "0", limit: "65536" },
        });
        expect(output.payload.status).toBe(200);
        expect(json<{ data: { output: string } }>(output).data.output).toContain(
          "background-output-proof",
        );
      },
      { timeout: 10000 },
    );
    const denied = await call({ method: "DELETE", path: `/api/shell/${id}`, query }, [
      "session.read",
    ]);
    expect(denied.payload.error?.code).toBe("permission_denied");
    const stopped = await call({ method: "DELETE", path: `/api/shell/${id}`, query });
    expect(stopped.payload.status).toBe(204);
    expect((await native(`/api/shell/${id}?${new URLSearchParams(query)}`)).status).toBe(404);
  } finally {
    await native(`/api/shell/${id}?${new URLSearchParams(query)}`, { method: "DELETE" });
  }
}, 30000);

// Cold native routes can answer before local plugin setup; the bridge must wait first.
async function slowActivation(setup: string) {
  const plugin = await mkdtemp(join(tmpdir(), "hoorse-slow-plugin-"));
  await writeFile(join(plugin, "server.mjs"), `export default { id: "slow", setup: ${setup} };\n`);
  return { href: pathToFileURL(plugin).href, remove: () => rm(plugin, { recursive: true }) };
}

test("a read that needs a cold Location's plugins waits for their activation, then is answered", async () => {
  // Hold the local batch across multiple readiness polls.
  const slow = await slowActivation(`() => new Promise((resolve) => setTimeout(resolve, 5_500))`);
  const cold = await isolatedOpenCode({ plugins: [slow.href] });
  const coldBridge = new OpenCodeBridge({ serviceFile: cold.serviceFile });
  try {
    const waitStarted = performance.now();
    const limits = await coldBridge.call(OWNER, {
      type: "opencode.call.request",
      requestId: randomUUID(),
      method: "GET",
      path: "/api/experimental/usage/limits",
      query: { "location[directory]": cold.directory },
    });
    expect(performance.now() - waitStarted).toBeGreaterThanOrEqual(5_000);
    expect(limits.payload.error).toBeNull();
    expect(limits.payload.status).toBe(200);
    expect(json<{ location: { directory: string } }>(limits).location.directory).toBe(
      cold.directory,
    );
  } finally {
    await coldBridge.close();
    await cold.close();
    await slow.remove();
  }
}, 60_000);

test("a Location that never finishes activating ends the wait with a named, bounded error", async () => {
  const hung = await slowActivation(`() => new Promise(() => {})`);
  const cold = await isolatedOpenCode({ plugins: [hung.href] });
  const coldBridge = new OpenCodeBridge({ serviceFile: cold.serviceFile, activationWaitMs: 500 });
  try {
    const limits = await coldBridge.call(OWNER, {
      type: "opencode.call.request",
      requestId: randomUUID(),
      method: "GET",
      path: "/api/experimental/usage/limits",
      query: { "location[directory]": cold.directory },
    });
    expect(limits.payload).toMatchObject({
      status: 0,
      error: {
        code: "location_not_ready",
        message: "OpenCode is still activating this folder's plugins. Try again in a moment.",
      },
    });
  } finally {
    await coldBridge.close();
    await cold.close();
    await hung.remove();
  }
}, 60_000);

test("plugin calls to a cold folder and the cold control folder wait for their plugins", async () => {
  // Hold the local batch beyond a short call deadline.
  const slow = await slowActivation(`() => new Promise((resolve) => setTimeout(resolve, 5_500))`);
  const cold = await isolatedOpenCode({ plugins: [PLUGIN, slow.href] });
  const control = join(cold.root, "data/opencode-improved/control");
  const listed = join(cold.root, "integrations");
  await mkdir(listed);
  const { openCodeRpcMethods } = await import("@hoorse/protocol/opencode-rpc-methods");
  const coldBridge = new OpenCodeBridge({
    serviceFile: cold.serviceFile,
    controlFolder: control,
    rpcMethods: openCodeRpcMethods,
  });
  const send = (request: Omit<OpenCodeCallRequest, "type" | "requestId">) =>
    coldBridge.call(OWNER, { type: "opencode.call.request", requestId: randomUUID(), ...request });
  try {
    const catalog = await send({
      method: "POST",
      path: "/api/rpc/opencode-improved/catalog.agent.list",
      query: { "location[directory]": cold.directory },
      body: { input: {} },
    });
    expect(catalog.payload).toMatchObject({
      status: 200,
      error: null,
      body: { encoding: "json", data: { output: { location: { directory: cold.directory } } } },
    });
    // Host-wide methods run in the control folder, a Location of its own that nothing has used.
    const hidden = await send({
      method: "POST",
      path: "/api/rpc/opencode-improved/projects.hidden.list",
      body: { input: null },
    });
    expect(hidden.payload).toMatchObject({
      status: 200,
      error: null,
      body: { encoding: "json", data: { output: { projectIDs: [], rev: 0 } } },
    });
    const integrations = await send({
      method: "GET",
      path: "/api/integration",
      query: { "location[directory]": listed },
    });
    expect(json<{ data: unknown[] }>(integrations).data.length).toBeGreaterThan(0);
  } finally {
    await coldBridge.close();
    await cold.close();
    await slow.remove();
  }
}, 90_000);

test("a provider read is host-wide: the Azure config read creates no project for the service's folder", async () => {
  // The service's own folder is its default project, which the sidebar lists. A config read with no
  // location activates that folder, so the read runs in the control folder instead.
  const fresh = await isolatedOpenCode({
    providers: { azure: { settings: { baseURL: "https://azure-usage.example.test/v1" } } },
  });
  const isolated = new OpenCodeBridge({
    serviceFile: fresh.serviceFile,
    controlFolder: join(fresh.root, "control"),
  });
  try {
    const urls = await isolated.providerBaseURLs(["azure", "not-configured"]);
    expect(urls).toEqual(["https://azure-usage.example.test/v1", null]);
    const response = await fetch(new URL("/api/project", fresh.url), { headers: fresh.headers });
    const folders = ((await response.json()) as { canonical: string }[]).map((p) => p.canonical);
    expect(folders).not.toContain(await realpath(fresh.directory));
  } finally {
    await isolated.close();
    await fresh.close();
  }
});

test("two Hoorse clients share OpenCode marks and recover them only on the same database", async () => {
  const scoped = await isolatedOpenCode({ plugins: [OPENCODE_IMPROVED_ROOT] });
  const controlFolder = join(scoped.env.XDG_DATA_HOME!, "opencode-improved/control");
  let allowNative = true;
  const daemon = await createTestHoorseDaemon({
    opencodeBridge: {
      serviceFile: scoped.serviceFile,
      controlFolder,
      endpointProvider: async () => {
        if (!allowNative) throw new Error("Native HTTP is blocked for the local snapshot");
        return { url: scoped.url, password: scoped.password };
      },
    },
  });
  const sockets: Awaited<ReturnType<typeof openSessionSocket>>[] = [];
  try {
    await awaitLocationActivation({ client: scoped.client, directory: scoped.directory });
    for (const id of ["marks-device-a", "marks-device-b"]) {
      const socket = await openSessionSocket(daemon.port, id);
      sockets.push(socket);
      socket.send({
        type: "opencode.events.subscribe.request",
        requestId: "discovery",
        discovery: true,
        folders: [],
        sessions: [],
      });
      expect(await socket.reply("opencode.events.subscribe.response", "discovery")).toMatchObject({
        payload: { error: null },
      });
    }
    const [first, second] = [sockets[0]!, sockets[1]!];
    const marks = async (
      socket: typeof first,
      method: "snapshot" | "apply",
      input: object = {},
    ) => {
      const requestId = randomUUID();
      socket.send({
        type: "opencode.call.request",
        method: "POST",
        path: `/api/rpc/opencode-improved/marks.${method}`,
        body: { input },
        requestId,
      });
      return socket
        .reply("opencode.call.response", requestId, { timeout: 8_000 })
        .catch((error: unknown) => {
          const failure = socket.messages.find(
            (message) => message.type === "rpc_error" && message.payload.requestId === requestId,
          );
          throw failure ? new Error(JSON.stringify(failure.payload), { cause: error }) : error;
        });
    };
    const pin = (socket: typeof first, sessionID: string) =>
      marks(socket, "apply", { sessionID, action: { op: "pin.set", pinned: true } });
    interface Snapshot {
      output: {
        epoch: string;
        revision: number;
        rows: { sessionID: string; pinnedAt: number | null; doneStay: number | null }[];
      };
    }
    const rows = [];
    for (let i = 0; i < 21; i++)
      rows.push(await scoped.client.session.create({ location: { directory: scoped.directory } }));
    for (const row of rows.slice(0, 19))
      expect((await pin(first, row.id)).payload.status).toBe(200);

    const done = await marks(first, "apply", {
      sessionID: rows[19]!.id,
      action: { op: "done.set", stay: rows[19]!.time.created },
    });
    expect(JSON.stringify(done.payload.body)).toContain(
      "Only an Idle session can be marked as done",
    );

    const race = await Promise.all([pin(first, rows[19]!.id), pin(second, rows[20]!.id)]);
    expect(race.filter(({ payload }) => payload.status === 200)).toHaveLength(1);
    expect(
      JSON.stringify(race.find(({ payload }) => payload.status !== 200)?.payload.body),
    ).toContain("Pin at most 20 chats");
    // This freshly admitted reader has no discovery subscription or cached marks. It must see
    // the acknowledged write with the daemon's native HTTP path blocked.
    const viewer = await openSessionSocket(daemon.port, "marks-viewer", ["session.read"]);
    sockets.push(viewer);
    const localSnapshot = async () => {
      allowNative = false;
      try {
        return json<Snapshot>(await marks(viewer, "snapshot")).output;
      } finally {
        allowNative = true;
      }
    };
    const snapshot = await localSnapshot();
    expect(snapshot.revision).toBe(20);
    expect(snapshot.rows).toHaveLength(20);
    const competing = new Set(rows.slice(19).map((row) => row.id));
    const winners = snapshot.rows.filter(({ sessionID }) => competing.has(sessionID));
    expect(winners).toHaveLength(1);
    const winner = winners[0]!.sessionID;
    for (const socket of [first, second]) {
      await waitFor(() =>
        expect(
          eventsOf(
            socket.messages.filter((m): m is OpenCodeOutbound => m.type === "opencode.event"),
          ),
        ).toContainEqual(
          expect.objectContaining({
            type: "rpc.opencode-improved.marks.changed",
            data: {
              epoch: snapshot.epoch,
              revision: 20,
              change: { sessionID: winner, pinnedAt: expect.any(Number), doneStay: null },
            },
          }),
        ),
      );
    }
    const before = rows.find((row) => row.id === winner)!;
    expect((await scoped.client.session.get({ sessionID: winner })).time.updated).toBe(
      before.time.updated,
    );

    const denied = await marks(viewer, "apply", {
      sessionID: winner,
      action: { op: "pin.set", pinned: false },
    });
    expect(denied.payload.error?.code).toBe("permission_denied");

    await scoped.client.session.prompt({ sessionID: winner, text: "Finish the fixture turn" });
    await scoped.client.experimental.session.wait({ sessionID: winner });
    const settled = await scoped.client.session.get({ sessionID: winner });
    const idle = settled.time.idle!;
    const viewed = await fetch(new URL(`/api/session/${winner}/view`, scoped.url), {
      method: "POST",
      headers: { ...scoped.headers, "content-type": "application/json" },
      body: JSON.stringify({ idle }),
    });
    expect(viewed.status).toBe(204);
    const stay = Math.max(settled.time.created, settled.time.busy ?? 0, idle);
    const marked = await marks(first, "apply", {
      sessionID: winner,
      action: { op: "done.set", stay },
    });
    expect(marked.payload.status).toBe(200);
    const withDone = await localSnapshot();
    expect(withDone.revision).toBe(21);
    expect(withDone.rows.find((row) => row.sessionID === winner)?.doneStay).toBe(stay);

    const restart = async () => {
      await scoped.restart();
      await awaitLocationActivation(
        { client: scoped.client, directory: controlFolder },
        { pluginID: "opencode-improved" },
      );
    };
    await restart();
    await waitFor(async () => expect(await localSnapshot()).toEqual(withDone), { timeout: 10_000 });
    scoped.env.OPENCODE_DB = join(scoped.root, "different.db");
    await restart();
    let fresh: Snapshot["output"] | undefined;
    await waitFor(
      async () => {
        fresh = await localSnapshot();
      },
      { timeout: 10_000 },
    );
    expect(fresh).toMatchObject({ revision: 0, rows: [] });
    expect(fresh?.epoch).not.toBe(snapshot.epoch);
  } finally {
    await Promise.all(sockets.map((socket) => socket.close()));
    await daemon.close();
    await scoped.close();
  }
}, 60_000);
