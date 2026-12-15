import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { OpenCode, type OpenCodeEvent } from "@opencode/client";
import { createHostClient } from "@hoorse/client/node";
import type { DaemonClient } from "@hoorse/client/internal/daemon-client";
import { waitFor } from "../../../../test-utils/bun.js";
import { testOpenCodeVersion } from "../../../../test-utils/opencode-binary.js";
import {
  OpenCodeCallError,
  type OpenCodeTunnel,
  type OpenCodeStreamFrame,
} from "@hoorse/client/opencode/tunnel";
import { isolatedOpenCode } from "./test-utils/isolated.js";
import { createTestHoorseDaemon } from "../server/test-utils/hoorse-daemon.js";
import { tunnelFetch } from "../server/test-utils/tunnel-fetch.js";

// OpenCode's own SDK client on the Hoorse tunnel: a booted daemon, the tested OpenCode with
// the scripted model, and the app's client SDK over the daemon WebSocket.
let service: Awaited<ReturnType<typeof isolatedOpenCode>>;
let daemon: Awaited<ReturnType<typeof createTestHoorseDaemon>>;
let client: DaemonClient;
let tunnel: OpenCodeTunnel;

beforeAll(async () => {
  service = await isolatedOpenCode();
  daemon = await createTestHoorseDaemon({ opencodeBridge: { serviceFile: service.serviceFile } });
  client = createHostClient(`127.0.0.1:${daemon.port}`, {
    clientId: randomUUID(),
    reconnect: { enabled: false },
  });
  await client.connect();
  tunnel = client.opencode;
}, 60_000);
afterAll(async () => {
  tunnel?.dispose();
  await client?.close();
  await daemon?.close();
  await service?.close();
});

function eventsOf(frames: OpenCodeStreamFrame[]): OpenCodeEvent[] {
  return frames.flatMap((frame) =>
    frame.type === "event" ? [frame.event as unknown as OpenCodeEvent] : [],
  );
}
function sessionOf(event: OpenCodeEvent): string | undefined {
  const data = event.data as { sessionID?: unknown };
  return typeof data.sessionID === "string" ? data.sessionID : undefined;
}

test("OpenCode's SDK client runs on the tunnel: reads, writes and refusals", async () => {
  const sdk = OpenCode.make({ baseUrl: "http://opencode.tunnel", fetch: tunnelFetch(tunnel) });
  expect((await sdk.server.info()).version).toBe(testOpenCodeVersion());
  const created = await sdk.session.create({
    title: "through the tunnel",
    location: { directory: service.directory },
  });
  expect((await sdk.session.get({ sessionID: created.id })).title).toBe("through the tunnel");
  const listed = await sdk.session.list({ order: "desc", limit: 50 });
  expect(listed.data.map((session) => session.id)).toContain(created.id);
  // A native HTTP error keeps its declared type through the tunnel.
  const missing = await sdk.session
    .get({ sessionID: "ses_00000000000000000000000000" })
    .catch((error: unknown) => error);
  expect(missing).toMatchObject({ _tag: expect.stringMatching(/NotFound|InvalidRequest/) });
  // A refused route never reaches OpenCode; the SDK's transport error carries the refusal.
  const refused = await sdk.agent.list().catch((error: unknown) => error);
  const cause = (refused as { cause?: unknown }).cause;
  expect(cause).toBeInstanceOf(OpenCodeCallError);
  expect(cause).toMatchObject({ code: "not_allowed" });
}, 30_000);

test("tiered listeners share one subscription and see a prompt by their demand", async () => {
  const sdk = OpenCode.make({ baseUrl: "http://opencode.tunnel", fetch: tunnelFetch(tunnel) });
  const sidebar: OpenCodeStreamFrame[] = [];
  const screen: OpenCodeStreamFrame[] = [];
  const discovery = tunnel.events({ discovery: true }, (frame) => sidebar.push(frame));
  await waitFor(() => expect(sidebar.at(-1)?.type).toBe("reset"));
  const session = await sdk.session.create({
    title: "watched",
    location: { directory: service.directory },
  });
  await waitFor(() =>
    expect(
      eventsOf(sidebar).some(
        (event) => event.type === "session.created" && sessionOf(event) === session.id,
      ),
    ).toBe(true),
  );
  const viewer = tunnel.events({ discovery: true, sessions: [session.id] }, (frame) =>
    screen.push(frame),
  );
  // The union changed: both listeners start the new epoch.
  await waitFor(() => expect(screen.at(-1)?.type).toBe("reset"));
  expect(sidebar.at(-1)).toEqual(screen.at(-1)!);
  expect(tunnel.getState().events.status).toBe("live");
  // The daemon requires a client-generated message ID, so a retried prompt is idempotent.
  await sdk.session.prompt({
    sessionID: session.id,
    id: `msg_${Date.now().toString(16).padStart(12, "0")}${randomUUID().replaceAll("-", "")}`,
    text: "Reply with the fixture text",
  });
  const finished = (frames: OpenCodeStreamFrame[]) =>
    eventsOf(frames).some(
      (event) => event.type === "session.execution.succeeded" && sessionOf(event) === session.id,
    );
  await waitFor(() => expect(finished(screen)).toBe(true), { timeout: 20_000 });
  await waitFor(() => expect(finished(sidebar)).toBe(true), { timeout: 20_000 });
  // One subscription carries the union, so content events reach every listener; each
  // listener filters what it renders. The daemon still never sends unselected sessions.
  expect(eventsOf(screen).some((event) => event.type === "session.text.delta")).toBe(true);
  const messages = await sdk.message.list({ sessionID: session.id });
  expect(JSON.stringify(messages)).toContain("fixture model reply");
  viewer.release();
  discovery.release();
  await waitFor(() => expect(tunnel.getState().events).toEqual({ status: "idle" }));
}, 60_000);

test("the public tunnel reports a synchronous local send refusal as a typed call error", async () => {
  const error = await tunnel
    .call({ method: "GET", path: `/api/${"a".repeat(8192)}` })
    .catch((failure: unknown) => failure);
  expect(error).toBeInstanceOf(OpenCodeCallError);
  // The client's own schema refused it before it left; the socket is fine.
  expect(error).toMatchObject({ code: "bad_request" });
  expect((await tunnel.call({ method: "GET", path: "/api/info" })).status).toBe(200);
});
