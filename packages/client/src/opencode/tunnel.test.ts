import { expect, test } from "bun:test";
import type { OpenCodeInbound, OpenCodeOutbound } from "@hoorse/protocol/opencode";
import {
  SessionInboundMessageSchema,
  type SessionOutboundMessage,
} from "@hoorse/protocol/messages";
import { DaemonMessageTooLargeError } from "../daemon-client-transport-utils.js";
import type { ConnectionState } from "../daemon-client.js";
import {
  OPENCODE_DEMAND_LIMITS,
  OpenCodeCallError,
  OpenCodeTunnel,
  type OpenCodeResumableStreamFrame,
  type OpenCodeStreamFrame,
  type OpenCodeTunnelHost,
} from "./tunnel.js";

// What the client's own schema throws for a session message it refuses.
function schemaRefusal(): Error {
  try {
    SessionInboundMessageSchema.assert({ type: "opencode.events.subscribe.request" });
  } catch (error) {
    if (error instanceof Error) return error;
  }
  throw new Error("The schema accepted an incomplete subscribe request");
}

// The daemon side of one client socket: what the tunnel sent and what the daemon answers.
function wire(initial: ConnectionState = { status: "connected" }) {
  const sent: OpenCodeInbound[] = [];
  // A send the client itself rejects while connected, as a schema or frame check would.
  let refuse: ((message: OpenCodeInbound) => Error | undefined) | undefined;
  const messages = new Set<(message: SessionOutboundMessage) => void>();
  const statuses = new Set<(state: ConnectionState) => void>();
  let state = initial;
  const host: OpenCodeTunnelHost = {
    subscribeRawMessages(handler) {
      messages.add(handler);
      return () => messages.delete(handler);
    },
    subscribeConnectionStatus(listener) {
      statuses.add(listener);
      listener(state);
      return () => statuses.delete(listener);
    },
    getConnectionState: () => state,
  };
  // Shaped like DaemonClient.sendSessionMessageOrThrow: while connected it validates and
  // frames the message synchronously, so a bad message throws before any Promise exists;
  // only a closed socket answers with a rejected Promise.
  const tunnel = new OpenCodeTunnel(host, (message) => {
    if (state.status !== "connected") return Promise.reject(new Error("Transport not connected"));
    SessionInboundMessageSchema.assert(message);
    const refused = refuse?.(message);
    if (refused) throw refused;
    sent.push(message);
    return Promise.resolve();
  });
  return {
    tunnel,
    sent,
    listeners: () => messages.size + statuses.size,
    deliver(message: OpenCodeOutbound) {
      for (const handler of messages) handler(message);
    },
    setState(next: ConnectionState) {
      state = next;
      for (const listener of statuses) listener(next);
    },
    last<Type extends OpenCodeInbound["type"]>(type: Type) {
      const found = sent.findLast((message) => message.type === type);
      if (!found) throw new Error(`Nothing sent of type ${type}`);
      return found as Extract<OpenCodeInbound, { type: Type }>;
    },
    count(type: OpenCodeInbound["type"]) {
      return sent.filter((message) => message.type === type).length;
    },
    refuseSends(next: typeof refuse) {
      refuse = next;
    },
  };
}
type Wire = ReturnType<typeof wire>;

function respond(
  connection: Wire,
  payload: Partial<Extract<OpenCodeOutbound, { type: "opencode.call.response" }>["payload"]>,
) {
  const request = connection.last("opencode.call.request");
  connection.deliver({
    type: "opencode.call.response",
    payload: {
      requestId: request.requestId,
      status: 200,
      headers: {},
      body: { encoding: "empty" },
      error: null,
      ...payload,
    },
  });
}

function accept(connection: Wire, subscriptionId = "sub-1", epoch = "epoch-1") {
  const request = connection.last("opencode.events.subscribe.request");
  connection.deliver({
    type: "opencode.events.subscribe.response",
    payload: { requestId: request.requestId, subscriptionId, epoch, error: null },
  });
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

test("a call sends the native request and resolves with the native status, headers and body", async () => {
  const connection = wire();
  const pending = connection.tunnel.call({
    method: "GET",
    path: "/api/session",
    query: { limit: "5" },
  });
  await tick();
  expect(connection.last("opencode.call.request")).toMatchObject({
    type: "opencode.call.request",
    method: "GET",
    path: "/api/session",
    query: { limit: "5" },
  });
  respond(connection, {
    status: 200,
    headers: { "content-type": "application/json" },
    body: { encoding: "json", data: { data: [], cursor: {} } },
  });
  expect(await pending).toEqual({
    status: 200,
    headers: { "content-type": "application/json" },
    body: { encoding: "json", data: { data: [], cursor: {} } },
  });
});

test("a daemon refusal rejects with its code, and version_mismatch becomes tunnel state", async () => {
  const connection = wire();
  const states: unknown[] = [];
  connection.tunnel.subscribeState((state) => states.push(state.versionMismatch));
  const refused = connection.tunnel.call({ method: "GET", path: "/api/agent" });
  await tick();
  respond(connection, {
    status: 0,
    error: { code: "not_allowed", message: "Use catalog.agent.list" },
  });
  const error = await refused.catch((failure: unknown) => failure);
  expect(error).toBeInstanceOf(OpenCodeCallError);
  expect(error).toMatchObject({ code: "not_allowed", message: "Use catalog.agent.list" });
  expect(connection.tunnel.getState().versionMismatch).toBeNull();

  const mutation = connection.tunnel.call({ method: "POST", path: "/api/session", body: {} });
  await tick();
  const message = "OpenCode 2.2.4 is older than the tested 2.2.5; update OpenCode to make changes";
  respond(connection, { status: 0, error: { code: "version_mismatch", message } });
  expect(await mutation.catch((failure: unknown) => failure)).toMatchObject({
    code: "version_mismatch",
  });
  expect(connection.tunnel.getState().versionMismatch).toBe(message);
  expect(states).toEqual([null, message]);
});

test("aborting a call cancels it on the daemon and ignores its late response", async () => {
  const connection = wire();
  const controller = new AbortController();
  const pending = connection.tunnel.call(
    { method: "POST", path: "/api/session/ses_1/prompt", body: {} },
    { signal: controller.signal },
  );
  await tick();
  const target = connection.last("opencode.call.request").requestId;
  controller.abort();
  const error = await pending.catch((failure: unknown) => failure);
  expect(error).toMatchObject({ name: "AbortError" });
  await tick();
  expect(connection.last("opencode.call.cancel.request")).toMatchObject({ target });
  respond(connection, { status: 0, error: { code: "cancelled", message: "Cancelled" } });
  expect(connection.tunnel.getState().versionMismatch).toBeNull();
});

test("a closed daemon socket rejects calls in flight and calls made while it is down", async () => {
  const connection = wire();
  const pending = connection.tunnel.call({ method: "POST", path: "/api/session", body: {} });
  await tick();
  connection.setState({ status: "disconnected", reason: "closed" });
  expect(await pending.catch((failure: unknown) => failure)).toMatchObject({
    code: "connection_lost",
  });
  const later = await connection.tunnel
    .call({ method: "GET", path: "/api/session" })
    .catch((failure: unknown) => failure);
  expect(later).toMatchObject({ code: "connection_lost" });
});

test("event demand is one union subscription; each new epoch resets every listener", async () => {
  const connection = wire();
  const first: OpenCodeStreamFrame[] = [];
  const second: OpenCodeStreamFrame[] = [];
  const sidebar = connection.tunnel.events({ discovery: true }, (frame) => first.push(frame));
  await tick();
  expect(connection.last("opencode.events.subscribe.request")).toMatchObject({
    discovery: true,
    folders: [],
    sessions: [],
  });
  accept(connection, "sub-1", "e1");
  expect(first).toEqual([{ type: "reset", generation: 1, reason: "reconnect" }]);
  expect(connection.tunnel.getState().events).toEqual({
    status: "live",
    subscriptionId: "sub-1",
    epoch: "e1",
  });

  const created = { type: "session.created", data: { sessionID: "ses_1" } };
  connection.deliver({
    type: "opencode.event",
    payload: { subscriptionId: "sub-1", epoch: "e1", events: [created] },
  });
  expect(first.at(-1)).toEqual({ type: "event", generation: 1, event: created });

  const screen = connection.tunnel.events(
    { discovery: true, folders: ["/tmp/project"], sessions: ["ses_1"] },
    (frame) => second.push(frame),
  );
  sidebar.update({ discovery: true, sessions: ["ses_2"] });
  await tick();
  // Changes in one turn coalesce into one request.
  expect(connection.count("opencode.events.subscribe.request")).toBe(2);
  expect(connection.last("opencode.events.subscribe.request")).toMatchObject({
    discovery: true,
    folders: ["/tmp/project"],
    sessions: ["ses_1", "ses_2"],
  });
  // An event of the old epoch still in flight is dropped once the new one is live.
  accept(connection, "sub-2", "e2");
  connection.deliver({
    type: "opencode.event",
    payload: { subscriptionId: "sub-1", epoch: "e1", events: [created] },
  });
  expect(first.at(-1)).toEqual({ type: "reset", generation: 2, reason: "reconnect" });
  expect(second).toEqual([{ type: "reset", generation: 2, reason: "reconnect" }]);

  screen.release();
  await tick();
  expect(connection.last("opencode.events.subscribe.request")).toMatchObject({
    discovery: true,
    folders: [],
    sessions: ["ses_2"],
  });
  sidebar.release();
  await tick();
  expect(connection.last("opencode.events.subscribe.request")).toMatchObject({
    discovery: false,
    folders: [],
    sessions: [],
  });
  connection.deliver({
    type: "opencode.events.subscribe.response",
    payload: {
      requestId: connection.last("opencode.events.subscribe.request").requestId,
      subscriptionId: null,
      epoch: null,
      error: null,
    },
  });
  expect(connection.tunnel.getState().events).toEqual({ status: "idle" });
  expect(second).toHaveLength(1);
});

test("a listener that joins an unchanged demand gets its own reset without a new request", async () => {
  const connection = wire();
  connection.tunnel.events({ discovery: true }, () => {});
  await tick();
  accept(connection);
  const late: OpenCodeStreamFrame[] = [];
  connection.tunnel.events({ discovery: true }, (frame) => late.push(frame));
  await tick();
  expect(connection.count("opencode.events.subscribe.request")).toBe(1);
  expect(late).toEqual([{ type: "reset", generation: 1, reason: "reconnect" }]);
});

test("gaps map to resets or a disconnect, and upstream_reconnect clears version state", async () => {
  const connection = wire();
  const frames: OpenCodeStreamFrame[] = [];
  connection.tunnel.events({ discovery: true }, (frame) => frames.push(frame));
  await tick();
  accept(connection, "sub-1", "e1");
  const gap = (epoch: string, reason: string) =>
    connection.deliver({
      type: "opencode.events.gap",
      payload: { subscriptionId: "sub-1", epoch, reason },
    });
  gap("e2", "overflow");
  gap("e3", "upstream_down");
  expect(connection.tunnel.getState().events).toEqual({
    status: "upstream_down",
    subscriptionId: "sub-1",
    epoch: "e3",
  });

  const mutation = connection.tunnel.call({ method: "POST", path: "/api/session", body: {} });
  await tick();
  respond(connection, { status: 0, error: { code: "version_mismatch", message: "older" } });
  await mutation.catch(() => {});
  gap("e4", "upstream_reconnect");
  const event = { type: "session.created", data: { sessionID: "ses_9" } };
  connection.deliver({
    type: "opencode.event",
    payload: { subscriptionId: "sub-1", epoch: "e4", events: [event] },
  });
  expect(frames).toEqual([
    { type: "reset", generation: 1, reason: "reconnect" },
    { type: "reset", generation: 2, reason: "overflow" },
    { type: "disconnected", generation: 3 },
    { type: "reset", generation: 4, reason: "restart" },
    { type: "event", generation: 4, event },
  ]);
  expect(connection.tunnel.getState().versionMismatch).toBeNull();

  gap("e5", "permissions_changed");
  await tick();
  expect(connection.count("opencode.events.subscribe.request")).toBe(2);
  expect(frames.at(-1)).toEqual({ type: "disconnected", generation: 5 });
});

test("a daemon socket loss disconnects listeners and the next connection subscribes again", async () => {
  const connection = wire();
  const frames: OpenCodeStreamFrame[] = [];
  connection.tunnel.events({ discovery: true, sessions: ["ses_1"] }, (frame) => frames.push(frame));
  await tick();
  accept(connection, "sub-1", "e1");
  connection.setState({ status: "disconnected", reason: "route closed" });
  expect(connection.tunnel.getState().events).toEqual({ status: "disconnected" });
  connection.setState({ status: "connecting", attempt: 1, reason: "backoff" });
  connection.setState({ status: "connected" });
  await tick();
  expect(connection.count("opencode.events.subscribe.request")).toBe(2);
  expect(connection.last("opencode.events.subscribe.request")).toMatchObject({
    discovery: true,
    sessions: ["ses_1"],
  });
  accept(connection, "sub-9", "e9");
  expect(frames).toEqual([
    { type: "reset", generation: 1, reason: "reconnect" },
    { type: "disconnected", generation: 2 },
    { type: "reset", generation: 3, reason: "reconnect" },
  ]);
});

type Answer = Extract<OpenCodeOutbound, { type: "opencode.events.subscribe.response" }>["payload"];
function answer(connection: Wire, payload: Partial<Answer>) {
  const request = connection.last("opencode.events.subscribe.request");
  connection.deliver({
    type: "opencode.events.subscribe.response",
    payload: {
      requestId: request.requestId,
      subscriptionId: "sub-1",
      epoch: "e1",
      error: null,
      ...payload,
    },
  });
}
const position = (epoch: string, lastEventId: number) => ({
  cursor: { epoch, lastEventId },
  startedAt: 100,
  serverTime: 200,
});
const created = { type: "session.created", data: { sessionID: "ses_1" } };
const renamed = { type: "session.renamed", data: { sessionID: "ses_1", title: "t" } };

test("after a socket loss a covered cursor resumes: resumable listeners keep state, others reset", async () => {
  const connection = wire();
  const kept: OpenCodeResumableStreamFrame[] = [];
  const plain: OpenCodeStreamFrame[] = [];
  const demand = { discovery: true, sessions: ["ses_1"] };
  connection.tunnel.events(demand, (frame) => kept.push(frame), { resumable: true });
  connection.tunnel.events(demand, (frame) => plain.push(frame));
  await tick();
  expect(connection.last("opencode.events.subscribe.request").resume).toBeUndefined();
  answer(connection, { stream: position("s1", 4) });
  connection.deliver({
    type: "opencode.event",
    payload: {
      subscriptionId: "sub-1",
      epoch: "e1",
      events: [created],
      cursor: { epoch: "s1", lastEventId: 7 },
    },
  });
  connection.setState({ status: "disconnected", reason: "route closed" });
  connection.setState({ status: "connected" });
  await tick();
  expect(connection.last("opencode.events.subscribe.request")).toMatchObject({
    ...demand,
    resume: { epoch: "s1", lastEventId: 7 },
  });
  answer(connection, {
    subscriptionId: "sub-2",
    epoch: "e2",
    replayed: true,
    replayedEvents: 1,
    stream: position("s1", 9),
  });
  // The response's position is ahead of the replay still to come: the point stays put.
  expect(connection.tunnel.resumePoint()?.cursor).toEqual({ epoch: "s1", lastEventId: 7 });
  connection.deliver({
    type: "opencode.event",
    payload: {
      subscriptionId: "sub-2",
      epoch: "e2",
      events: [renamed],
      cursor: { epoch: "s1", lastEventId: 9 },
    },
  });
  expect(kept).toEqual([
    { type: "reset", generation: 1, reason: "reconnect", stream: position("s1", 4) },
    { type: "event", generation: 1, event: created },
    { type: "disconnected", generation: 2 },
    { type: "resumed", generation: 3 },
    { type: "event", generation: 3, event: renamed },
  ]);
  expect(plain.map((frame) => frame.type)).toEqual([
    "reset",
    "event",
    "disconnected",
    "reset",
    "event",
  ]);
  expect(connection.tunnel.resumePoint()).toEqual({
    cursor: { epoch: "s1", lastEventId: 9 },
    demand: { discovery: true, folders: [], sessions: ["ses_1"] },
  });
});

test("an uncovered cursor resets with the daemon's position; only a demand within the point resumes", async () => {
  const connection = wire();
  const frames: OpenCodeResumableStreamFrame[] = [];
  const handle = connection.tunnel.events(
    { discovery: true, sessions: ["ses_1", "ses_2"] },
    (frame) => frames.push(frame),
    { resumable: true },
  );
  await tick();
  answer(connection, { stream: position("s1", 4) });
  connection.setState({ status: "disconnected", reason: "route closed" });
  connection.setState({ status: "connected" });
  await tick();
  expect(connection.last("opencode.events.subscribe.request").resume).toEqual({
    epoch: "s1",
    lastEventId: 4,
  });
  answer(connection, {
    subscriptionId: "sub-2",
    epoch: "e2",
    replayed: false,
    stream: position("s2", 0),
  });
  expect(frames.at(-1)).toEqual({
    type: "reset",
    generation: 3,
    reason: "reconnect",
    stream: position("s2", 0),
  });
  expect(connection.tunnel.resumePoint()?.cursor).toEqual({ epoch: "s2", lastEventId: 0 });

  // A wider demand needs snapshots of what it adds: no resume.
  connection.setState({ status: "disconnected", reason: "route closed" });
  handle.update({ discovery: true, sessions: ["ses_1", "ses_2", "ses_3"] });
  connection.setState({ status: "connected" });
  await tick();
  expect(connection.last("opencode.events.subscribe.request").resume).toBeUndefined();
  answer(connection, { subscriptionId: "sub-3", epoch: "e3", stream: position("s2", 3) });
  // A narrower one replays through its own filter.
  connection.setState({ status: "disconnected", reason: "route closed" });
  handle.update({ sessions: ["ses_3"] });
  connection.setState({ status: "connected" });
  await tick();
  expect(connection.last("opencode.events.subscribe.request")).toMatchObject({
    discovery: false,
    sessions: ["ses_3"],
    resume: { epoch: "s2", lastEventId: 3 },
  });
});

// A live subscription with one event delivered and position 7 to resume from.
async function liveWithPosition() {
  const connection = wire();
  const kept: OpenCodeResumableStreamFrame[] = [];
  const plain: OpenCodeStreamFrame[] = [];
  const first = { discovery: true, sessions: ["ses_1"] };
  const handle = connection.tunnel.events(first, (frame) => kept.push(frame), { resumable: true });
  connection.tunnel.events(first, (frame) => plain.push(frame));
  await tick();
  answer(connection, {
    stream: position("s1", 4),
  });
  connection.deliver({
    type: "opencode.event",
    payload: {
      subscriptionId: "sub-1",
      epoch: "e1",
      events: [created],
      cursor: { epoch: "s1", lastEventId: 7 },
    },
  });
  return { connection, kept, plain, handle };
}

test("a live widening resumes from the stream position: added sessions are named, the rest keep their state", async () => {
  const { connection, kept, plain, handle } = await liveWithPosition();
  handle.update({ discovery: true, sessions: ["ses_1", "ses_2"] });
  await tick();
  expect(connection.last("opencode.events.subscribe.request")).toMatchObject({
    discovery: true,
    sessions: ["ses_1", "ses_2"],
    resume: { epoch: "s1", lastEventId: 7 },
    // The replay is the demand the cursor was earned under, within the request's own.
    replayDemand: { discovery: true, folders: [], sessions: ["ses_1"] },
  });
  // The old subscription's events while the answer is on its way are replayed with it, so they
  // are neither applied now nor counted into the point.
  connection.deliver({
    type: "opencode.event",
    payload: {
      subscriptionId: "sub-1",
      epoch: "e1",
      events: [renamed],
      cursor: { epoch: "s1", lastEventId: 8 },
    },
  });
  expect(kept.filter((frame) => frame.type === "event")).toHaveLength(1);
  expect(connection.tunnel.resumePoint()?.cursor.lastEventId).toBe(7);

  answer(connection, {
    subscriptionId: "sub-1",
    epoch: "e2",
    replayed: true,
    replayedEvents: 1,
    stream: position("s1", 9),
  });
  expect(kept.at(-1)).toEqual({
    type: "resumed",
    generation: 2,
    added: { discovery: false, folders: [], sessions: ["ses_2"] },
  });
  // A listener that cannot keep its state starts over, as it does for any resume.
  expect(plain.at(-1)).toEqual({ type: "reset", generation: 2, reason: "reconnect" });
  connection.deliver({
    type: "opencode.event",
    payload: {
      subscriptionId: "sub-1",
      epoch: "e2",
      events: [renamed],
      cursor: { epoch: "s1", lastEventId: 8 },
    },
  });
  expect(kept.at(-1)).toEqual({ type: "event", generation: 2, event: renamed });
});

test("the point stays within the demand it was earned under until the stream passes where a widening started", async () => {
  const { connection, handle } = await liveWithPosition();
  handle.update({ discovery: true, sessions: ["ses_1", "ses_2"] });
  await tick();
  answer(connection, {
    subscriptionId: "sub-1",
    epoch: "e2",
    replayed: true,
    replayedEvents: 1,
    stream: position("s1", 9),
  });
  // The replay delivers what ses_1 missed, up to 8. The added session was read after 9, so a
  // cursor of 8 does not yet cover it: resuming ses_2 from there would replay what its read has.
  connection.deliver({
    type: "opencode.event",
    payload: {
      subscriptionId: "sub-1",
      epoch: "e2",
      events: [renamed],
      cursor: { epoch: "s1", lastEventId: 8 },
    },
  });
  expect(connection.tunnel.resumePoint()).toEqual({
    cursor: { epoch: "s1", lastEventId: 8 },
    demand: { discovery: true, folders: [], sessions: ["ses_1"] },
  });
  connection.deliver({
    type: "opencode.event",
    payload: {
      subscriptionId: "sub-1",
      epoch: "e2",
      events: [created],
      cursor: { epoch: "s1", lastEventId: 10 },
    },
  });
  expect(connection.tunnel.resumePoint()).toEqual({
    cursor: { epoch: "s1", lastEventId: 10 },
    demand: { discovery: true, folders: [], sessions: ["ses_1", "ses_2"] },
  });
});

test("a widening with no event to replay holds the whole demand at the response's position at once", async () => {
  const { connection, handle } = await liveWithPosition();
  handle.update({ discovery: true, sessions: ["ses_1", "ses_2"] });
  await tick();
  answer(connection, {
    subscriptionId: "sub-1",
    epoch: "e2",
    replayed: true,
    replayedEvents: 0,
    stream: position("s1", 9),
  });
  // Nothing is left to wait for, so an idle chat's next change or reconnect can resume from here.
  expect(connection.tunnel.resumePoint()).toEqual({
    cursor: { epoch: "s1", lastEventId: 9 },
    demand: { discovery: true, folders: [], sessions: ["ses_1", "ses_2"] },
  });
});

test("a change before any cursor has reached a widening's added session adds it again and still resumes", async () => {
  const connection = wire();
  const kept: OpenCodeResumableStreamFrame[] = [];
  const handle = connection.tunnel.events(
    { discovery: true, sessions: ["ses_1"] },
    (frame) => kept.push(frame),
    { resumable: true },
  );
  await tick();
  answer(connection, { stream: position("s1", 4) });
  connection.deliver({
    type: "opencode.event",
    payload: {
      subscriptionId: "sub-1",
      epoch: "e1",
      events: [created],
      cursor: { epoch: "s1", lastEventId: 7 },
    },
  });
  handle.update({ discovery: true, sessions: ["ses_1", "ses_2"] });
  await tick();
  answer(connection, {
    subscriptionId: "sub-1",
    epoch: "e2",
    replayed: true,
    replayedEvents: 1,
    stream: position("s1", 9),
  });
  // Nothing has been delivered since, so the cursor (7) covers ses_1 and not ses_2, which was read
  // after 9: it is added again, and read again, instead of the whole stream starting over.
  handle.update({ discovery: true, sessions: ["ses_2", "ses_3"] });
  await tick();
  const request = connection.last("opencode.events.subscribe.request");
  expect(request).toMatchObject({
    sessions: ["ses_2", "ses_3"],
    resume: { epoch: "s1", lastEventId: 7 },
    replayDemand: { discovery: true, folders: [], sessions: [] },
  });
  answer(connection, {
    subscriptionId: "sub-1",
    epoch: "e3",
    replayed: true,
    replayedEvents: 1,
    stream: position("s1", 12),
  });
  expect(kept.at(-1)).toEqual({
    type: "resumed",
    generation: 3,
    added: { discovery: false, folders: [], sessions: ["ses_2", "ses_3"] },
  });
});

test("a live narrowing resumes through its own filter with nothing added", async () => {
  const connection = wire();
  const kept: OpenCodeResumableStreamFrame[] = [];
  const handle = connection.tunnel.events(
    { discovery: true, sessions: ["ses_1", "ses_2"] },
    (frame) => kept.push(frame),
    { resumable: true },
  );
  await tick();
  answer(connection, { stream: position("s1", 4) });
  connection.deliver({
    type: "opencode.event",
    payload: {
      subscriptionId: "sub-1",
      epoch: "e1",
      events: [created],
      cursor: { epoch: "s1", lastEventId: 7 },
    },
  });
  handle.update({ discovery: true, sessions: ["ses_1"] });
  await tick();
  const request = connection.last("opencode.events.subscribe.request");
  expect(request).toMatchObject({
    discovery: true,
    sessions: ["ses_1"],
    resume: { lastEventId: 7 },
  });
  expect(request.replayDemand).toBeUndefined();
  answer(connection, {
    subscriptionId: "sub-1",
    epoch: "e2",
    replayed: true,
    replayedEvents: 1,
    stream: position("s1", 9),
  });
  expect(kept.at(-1)).toEqual({ type: "resumed", generation: 2 });
});

test("a live change the daemon could not replay resets with its position", async () => {
  const { connection, kept, handle } = await liveWithPosition();
  handle.update({ discovery: true, sessions: ["ses_1", "ses_2"] });
  await tick();
  answer(connection, {
    subscriptionId: "sub-1",
    epoch: "e2",
    replayed: false,
    stream: position("s2", 0),
  });
  expect(kept.at(-1)).toEqual({
    type: "reset",
    generation: 2,
    reason: "reconnect",
    stream: position("s2", 0),
  });
});

test("two live changes before the first answer resume once, with what both added", async () => {
  const { connection, kept, handle } = await liveWithPosition();
  handle.update({ discovery: true, sessions: ["ses_1", "ses_2"] });
  await tick();
  handle.update({ discovery: true, sessions: ["ses_1", "ses_2", "ses_3"] });
  await tick();
  expect(connection.count("opencode.events.subscribe.request")).toBe(3);
  const request = connection.last("opencode.events.subscribe.request");
  expect(request).toMatchObject({
    resume: { lastEventId: 7 },
    replayDemand: { discovery: true, folders: [], sessions: ["ses_1"] },
  });
  answer(connection, {
    subscriptionId: "sub-1",
    epoch: "e2",
    replayed: true,
    replayedEvents: 1,
    stream: position("s1", 9),
  });
  expect(kept.at(-1)).toEqual({
    type: "resumed",
    generation: 2,
    added: { discovery: false, folders: [], sessions: ["ses_2", "ses_3"] },
  });
});

test("the resume point outlives an empty demand and can be seeded from a saved cache", async () => {
  const connection = wire();
  const demand = { sessions: ["ses_1"] };
  const handle = connection.tunnel.events(demand, () => {}, { resumable: true });
  await tick();
  answer(connection, { stream: position("s1", 2) });
  connection.deliver({
    type: "opencode.event",
    payload: {
      subscriptionId: "sub-1",
      epoch: "e1",
      events: [created],
      cursor: { epoch: "s1", lastEventId: 5 },
    },
  });
  handle.release();
  await tick();
  answer(connection, { subscriptionId: null, epoch: null });
  const saved = connection.tunnel.resumePoint();
  expect(saved?.cursor).toEqual({ epoch: "s1", lastEventId: 5 });
  connection.tunnel.events(demand, () => {}, { resumable: true });
  await tick();
  expect(connection.last("opencode.events.subscribe.request").resume).toEqual(saved!.cursor);

  // A cold start: a new client with the point its cache stored.
  const cold = wire();
  cold.tunnel.setResumePoint(JSON.parse(JSON.stringify(saved)));
  cold.tunnel.events(demand, () => {}, { resumable: true });
  await tick();
  expect(cold.last("opencode.events.subscribe.request").resume).toEqual(saved!.cursor);
});

test("gaps move the resume point to their position, or clear it when the stream is gone", async () => {
  const connection = wire();
  connection.tunnel.events({ discovery: true }, () => {}, { resumable: true });
  await tick();
  answer(connection, { stream: position("s1", 2) });
  const gap = (
    reason: string,
    stream?: ReturnType<typeof position> | { cursor: null; startedAt: null; serverTime: number },
  ) =>
    connection.deliver({
      type: "opencode.events.gap",
      payload: {
        subscriptionId: "sub-1",
        epoch: `e-${reason}`,
        reason,
        ...(stream ? { stream } : {}),
      },
    });
  gap("upstream_down", { cursor: null, startedAt: null, serverTime: 300 });
  expect(connection.tunnel.resumePoint()).toBeNull();
  gap("upstream_reconnect", position("s2", 0));
  expect(connection.tunnel.resumePoint()?.cursor).toEqual({ epoch: "s2", lastEventId: 0 });
  gap("overflow", position("s2", 40));
  expect(connection.tunnel.resumePoint()?.cursor).toEqual({ epoch: "s2", lastEventId: 40 });
  gap("permissions_changed", position("s2", 41));
  expect(connection.tunnel.resumePoint()).toBeNull();
});

test("a refused subscription reports its error and disconnects listeners", async () => {
  const connection = wire();
  const frames: OpenCodeStreamFrame[] = [];
  connection.tunnel.events({ discovery: true }, (frame) => frames.push(frame));
  await tick();
  const request = connection.last("opencode.events.subscribe.request");
  // A superseded request's answer never changes state.
  connection.deliver({
    type: "opencode.events.subscribe.response",
    payload: {
      requestId: "older-request",
      subscriptionId: null,
      epoch: null,
      error: { code: "cancelled", message: "replaced" },
    },
  });
  expect(connection.tunnel.getState().events).toEqual({ status: "subscribing" });
  connection.deliver({
    type: "opencode.events.subscribe.response",
    payload: {
      requestId: request.requestId,
      subscriptionId: null,
      epoch: null,
      error: { code: "permission_denied", message: "Needs session.read" },
    },
  });
  const state = connection.tunnel.getState().events;
  expect(state.status).toBe("failed");
  expect(state.status === "failed" && state.error).toMatchObject({ code: "permission_denied" });
  expect(frames).toEqual([{ type: "disconnected", generation: 1 }]);
  expect(connection.tunnel.retryEvents()).toBe(true);
  await tick();
  const retried = connection.last("opencode.events.subscribe.request");
  expect(retried.requestId).not.toBe(request.requestId);
  expect(connection.count("opencode.events.subscribe.request")).toBe(2);
  expect(connection.tunnel.getState().events.status).toBe("subscribing");
  expect(connection.tunnel.retryEvents()).toBe(true);
  await tick();
  expect(connection.count("opencode.events.subscribe.request")).toBe(2);
  connection.deliver({
    type: "opencode.events.subscribe.response",
    payload: { requestId: retried.requestId, subscriptionId: "retried", epoch: "e1", error: null },
  });
  expect(connection.tunnel.getState().events.status).toBe("live");
  expect(connection.tunnel.retryEvents()).toBe(false);
});

test("dispose ends the subscription, rejects calls and detaches from the client", async () => {
  const connection = wire();
  connection.tunnel.events({ discovery: true }, () => {});
  const pending = connection.tunnel
    .call({ method: "GET", path: "/api/session" })
    .catch((failure: unknown) => failure);
  await tick();
  accept(connection);
  expect(connection.listeners()).toBe(2);
  connection.tunnel.dispose();
  await tick();
  expect(connection.last("opencode.events.subscribe.request")).toMatchObject({
    discovery: false,
    folders: [],
    sessions: [],
  });
  expect(await pending).toMatchObject({ code: "connection_lost" });
  expect(connection.listeners()).toBe(0);
});

function refusal(connection: Wire) {
  const events = connection.tunnel.getState().events;
  return events.status === "failed" ? events.error : undefined;
}
const folders = (count: number) => Array.from({ length: count }, (_, index) => `/tmp/f${index}`);
const sessions = (count: number, prefix = "ses_") =>
  Array.from({ length: count }, (_, index) => `${prefix}${index}`);

test("the client enforces the daemon's demand limits and says which one was crossed", () => {
  expect(OPENCODE_DEMAND_LIMITS).toEqual({ folders: 8, sessions: 32 });
});

test("a union over the folder limit fails locally, sends nothing and recovers when it shrinks", async () => {
  const connection = wire();
  const frames: OpenCodeStreamFrame[] = [];
  const handle = connection.tunnel.events({ discovery: true, folders: folders(9) }, (frame) =>
    frames.push(frame),
  );
  await tick();
  expect(connection.count("opencode.events.subscribe.request")).toBe(0);
  expect(refusal(connection)).toMatchObject({
    code: "bad_request",
    message: "A subscription selects at most 8 folders and 32 sessions; this one has 9 folders",
  });
  expect(frames).toEqual([{ type: "disconnected", generation: 1 }]);

  // A new socket keeps the verdict instead of hanging in subscribing.
  connection.setState({ status: "disconnected" });
  connection.setState({ status: "connected" });
  await tick();
  expect(connection.count("opencode.events.subscribe.request")).toBe(0);
  expect(refusal(connection)).toMatchObject({ code: "bad_request" });

  handle.update({ discovery: true, folders: folders(8) });
  await tick();
  expect(connection.last("opencode.events.subscribe.request").folders).toHaveLength(8);
  accept(connection);
  expect(connection.tunnel.getState().events.status).toBe("live");
  expect(frames.at(-1)).toMatchObject({ type: "reset", reason: "reconnect" });
});

test("listeners whose union crosses the session limit end the live subscription", async () => {
  const connection = wire();
  const first: OpenCodeStreamFrame[] = [];
  connection.tunnel.events({ discovery: true, sessions: sessions(20, "a_") }, (frame) =>
    first.push(frame),
  );
  await tick();
  accept(connection, "sub-1", "e1");
  const second = connection.tunnel.events({ sessions: sessions(20, "b_") }, () => {});
  await tick();
  expect(refusal(connection)).toMatchObject({
    code: "bad_request",
    message: "A subscription selects at most 8 folders and 32 sessions; this one has 40 sessions",
  });
  expect(first.at(-1)).toEqual({ type: "disconnected", generation: 2 });
  // The daemon stops streaming the old demand, and its answer keeps the failure visible.
  expect(connection.last("opencode.events.subscribe.request")).toMatchObject({
    discovery: false,
    folders: [],
    sessions: [],
  });
  connection.deliver({
    type: "opencode.events.subscribe.response",
    payload: {
      requestId: connection.last("opencode.events.subscribe.request").requestId,
      subscriptionId: null,
      epoch: null,
      error: null,
    },
  });
  expect(refusal(connection)).toMatchObject({ code: "bad_request" });
  connection.deliver({
    type: "opencode.event",
    payload: {
      subscriptionId: "sub-1",
      epoch: "e1",
      events: [{ type: "session.created", data: {} }],
    },
  });
  expect(first.at(-1)).toEqual({ type: "disconnected", generation: 2 });

  second.release();
  await tick();
  expect(connection.last("opencode.events.subscribe.request").sessions).toHaveLength(20);
});

test("global forms, empty and oversized IDs are refused before they leave the client", async () => {
  for (const [demand, message] of [
    [{ sessions: ["global"] }, "Select a folder to follow its global forms"],
    [{ sessions: [""] }, "Session IDs are 1 to 256 characters"],
    [{ sessions: ["s".repeat(257)] }, "Session IDs are 1 to 256 characters"],
    [{ folders: [""] }, "Folders are 1 to 8192 characters"],
    [{ folders: ["/".repeat(8193)] }, "Folders are 1 to 8192 characters"],
  ] as const) {
    const connection = wire();
    connection.tunnel.events(demand, () => {});
    await tick();
    expect(connection.count("opencode.events.subscribe.request")).toBe(0);
    expect(refusal(connection)).toMatchObject({ code: "bad_request", message });
  }
});

test("a subscribe the client's own socket rejects fails instead of staying subscribing", async () => {
  const connection = wire();
  const frames: OpenCodeStreamFrame[] = [];
  const refused = schemaRefusal();
  connection.refuseSends(() => refused);
  const handle = connection.tunnel.events({ discovery: true }, (frame) => frames.push(frame));
  await tick();
  await tick();
  expect(refusal(connection)).toMatchObject({ code: "bad_request", message: refused.message });
  expect(frames).toEqual([{ type: "disconnected", generation: 1 }]);

  connection.refuseSends(undefined);
  handle.update({ discovery: true, sessions: ["ses_1"] });
  await tick();
  accept(connection);
  expect(connection.tunnel.getState().events.status).toBe("live");
});

test("a demand past the wire's own bounds fails as bad_request, never as an uncaught throw", async () => {
  const connection = wire();
  const frames: OpenCodeStreamFrame[] = [];
  connection.tunnel.events({ sessions: sessions(257) }, (frame) => frames.push(frame));
  await tick();
  expect(refusal(connection)).toMatchObject({
    code: "bad_request",
    message: "A subscription selects at most 8 folders and 32 sessions; this one has 257 sessions",
  });
  expect(frames).toEqual([{ type: "disconnected", generation: 1 }]);
});

test("a call the socket refuses synchronously rejects with its code and leaves nothing pending", async () => {
  const connection = wire();
  connection.refuseSends((message) =>
    message.type === "opencode.call.request"
      ? new DaemonMessageTooLargeError(9 * 1024 * 1024, 8 * 1024 * 1024)
      : undefined,
  );
  const controller = new AbortController();
  const refused = await connection.tunnel
    .call(
      { method: "POST", path: "/api/session/ses_1/prompt", body: { text: "x" } },
      { signal: controller.signal },
    )
    .catch((error: unknown) => error);
  expect(refused).toBeInstanceOf(OpenCodeCallError);
  expect(refused).toMatchObject({ code: "too_large" });
  // Nothing is left to cancel: the call's entry and its abort listener are gone.
  controller.abort();
  await tick();
  expect(connection.count("opencode.call.cancel.request")).toBe(0);
});

// Shared reads: OpenChamber's loaders hand a second caller the request already under way; here the
// tunnel does it for reads that opt in, and only while nothing could have changed their answer.
const read = { method: "GET", path: "/api/session/ses_1" } as const;

test("identical shared reads in flight are one request, and each caller gets the answer", async () => {
  const connection = wire();
  const first = connection.tunnel.call(read, { share: true });
  const second = connection.tunnel.call({ ...read }, { share: true });
  await tick();
  expect(connection.count("opencode.call.request")).toBe(1);
  respond(connection, { body: { encoding: "json", data: { id: "ses_1" } } });
  const [one, two] = await Promise.all([first, second]);
  expect(one.body).toEqual({ encoding: "json", data: { id: "ses_1" } });
  expect(two).toEqual(one);
});

test("a shared read is sent again once the earlier one has answered", async () => {
  const connection = wire();
  const first = connection.tunnel.call(read, { share: true });
  await tick();
  respond(connection, { body: { encoding: "json", data: { n: 1 } } });
  await first;
  const second = connection.tunnel.call(read, { share: true });
  await tick();
  expect(connection.count("opencode.call.request")).toBe(2);
  respond(connection, { body: { encoding: "json", data: { n: 2 } } });
  expect((await second).body).toEqual({ encoding: "json", data: { n: 2 } });
});

test("a read asked for after an event or a write does not join one sent before it", async () => {
  const connection = wire();
  connection.tunnel.events({ discovery: true }, () => {});
  await tick();
  accept(connection, "sub-1", "e1");
  const before = connection.tunnel.call(read, { share: true });
  await tick();
  // An event may be what made the caller ask again: it needs an answer that follows the event.
  connection.deliver({
    type: "opencode.event",
    payload: {
      subscriptionId: "sub-1",
      epoch: "e1",
      events: [{ type: "session.renamed", data: {} }],
    },
  });
  const afterEvent = connection.tunnel.call(read, { share: true });
  await tick();
  expect(connection.count("opencode.call.request")).toBe(2);
  // The same goes for any call that is not shared, a mutation above all.
  void connection.tunnel.call({ method: "POST", path: "/api/session/ses_1/rename", body: {} });
  const afterWrite = connection.tunnel.call(read, { share: true });
  await tick();
  expect(connection.count("opencode.call.request")).toBe(4);
  // Two reads with nothing between them still share.
  void connection.tunnel.call(read, { share: true });
  await tick();
  expect(connection.count("opencode.call.request")).toBe(4);
  for (const request of connection.sent.filter((m) => m.type === "opencode.call.request"))
    connection.deliver({
      type: "opencode.call.response",
      payload: {
        requestId: request.requestId,
        status: 200,
        headers: {},
        body: { encoding: "empty" },
        error: null,
      },
    });
  await Promise.all([before, afterEvent, afterWrite]);
});

test("shared reads differ by path, query, body and headers", async () => {
  const connection = wire();
  void connection.tunnel.call(read, { share: true });
  void connection.tunnel.call({ ...read, query: { "location[directory]": "/a" } }, { share: true });
  void connection.tunnel.call({ ...read, query: { "location[directory]": "/b" } }, { share: true });
  void connection.tunnel.call({ ...read, headers: { range: "bytes=0-3" } }, { share: true });
  void connection.tunnel.call({ method: "POST", path: "/api/x", body: { a: 1 } }, { share: true });
  void connection.tunnel.call({ method: "POST", path: "/api/x", body: { a: 2 } }, { share: true });
  void connection.tunnel.call({ method: "POST", path: "/api/x", body: { a: 1 } }, { share: true });
  await tick();
  expect(connection.count("opencode.call.request")).toBe(6);
});

test("one sharer aborting leaves the read to the others; the last one cancels it", async () => {
  const connection = wire();
  const early = new AbortController();
  const late = new AbortController();
  const first = connection.tunnel.call(read, { share: true, signal: early.signal });
  const second = connection.tunnel.call(read, { share: true, signal: late.signal });
  const third = connection.tunnel.call(read, { share: true });
  await tick();
  const target = connection.last("opencode.call.request").requestId;
  early.abort();
  expect(await first.catch((failure: unknown) => failure)).toMatchObject({ name: "AbortError" });
  await tick();
  expect(connection.count("opencode.call.cancel.request")).toBe(0);
  late.abort();
  expect(await second.catch((failure: unknown) => failure)).toMatchObject({ name: "AbortError" });
  await tick();
  expect(connection.count("opencode.call.cancel.request")).toBe(0);
  respond(connection, { body: { encoding: "json", data: { ok: true } } });
  expect((await third).body).toEqual({ encoding: "json", data: { ok: true } });

  // With nobody left, the daemon is told to stop and the read is not offered to a newcomer.
  const only = new AbortController();
  const lonely = connection.tunnel.call(read, { share: true, signal: only.signal });
  await tick();
  const lonelyTarget = connection.last("opencode.call.request").requestId;
  expect(lonelyTarget).not.toBe(target);
  only.abort();
  await lonely.catch(() => {});
  await tick();
  expect(connection.last("opencode.call.cancel.request")).toMatchObject({ target: lonelyTarget });
  void connection.tunnel.call(read, { share: true });
  await tick();
  expect(connection.count("opencode.call.request")).toBe(3);
});

test("a refusal or a lost socket rejects every sharer, and the next read starts over", async () => {
  const connection = wire();
  const first = connection.tunnel.call(read, { share: true });
  const second = connection.tunnel.call(read, { share: true });
  await tick();
  respond(connection, { status: 0, error: { code: "not_allowed", message: "No" } });
  expect(await first.catch((failure: unknown) => failure)).toMatchObject({ code: "not_allowed" });
  expect(await second.catch((failure: unknown) => failure)).toMatchObject({ code: "not_allowed" });
  const third = connection.tunnel.call(read, { share: true });
  const fourth = connection.tunnel.call(read, { share: true });
  await tick();
  expect(connection.count("opencode.call.request")).toBe(2);
  connection.setState({ status: "disconnected", reason: "closed" });
  expect(await third.catch((failure: unknown) => failure)).toMatchObject({
    code: "connection_lost",
  });
  expect(await fourth.catch((failure: unknown) => failure)).toMatchObject({
    code: "connection_lost",
  });
});
