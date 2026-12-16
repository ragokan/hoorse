// Deterministic cold-start payload count: a host with 2,000 delegation edges must not pay for
// edges.list before anything retained it, and the whole sync stays well under its bytes.
import { describe, expect, test } from "nsh/test";
import { buildFixture, FakeLink, FakeTransport, fixtureIds } from "../fixtures";
import { until } from "../fixtures/test-helpers";
import type { HostEntry } from "../hosts/registry";
import type { OpenCodeCall, OpenCodeCallResult } from "../transport";
import { HostStore } from "./host-store";

const NOW = 1_700_000_000_000;
const encoder = new TextEncoder();
const utf8Bytes = (value: string) => encoder.encode(value).length;

function replyBytes(result: OpenCodeCallResult): number {
  if (result.body.encoding === "json") return utf8Bytes(JSON.stringify(result.body.data));
  if (result.body.encoding === "base64") return utf8Bytes(result.body.data);
  return 0;
}

describe("cold-start bytes with 2,000 edges", () => {
  test("the cold start issues no edges.list and stays below the dead-edge payload", async () => {
    const fixture = buildFixture(NOW);
    fixture.edges = Array.from({ length: 2000 }, (_, index) => ({
      parentSessionID: fixtureIds.parent,
      sessionID: `ses_fx_edge_${index}`,
      operationID: `op_fx_${index}`,
    }));
    const fake = new FakeTransport(fixture, { streamDelayMs: 1 });
    const original = fake.call.bind(fake);
    let recording = true;
    let requestBytes = 0;
    let replyBytesTotal = 0;
    let edgeReplyBytes = 0;
    let calls = 0;
    fake.call = async (input: OpenCodeCall, options?: { signal?: AbortSignal; share?: boolean }): Promise<OpenCodeCallResult> => {
      const request = utf8Bytes(JSON.stringify(input));
      const result = await original(input, options);
      const reply = replyBytes(result);
      if (recording) {
        calls += 1;
        requestBytes += request;
        replyBytesTotal += reply;
        if (input.path === "/api/rpc/opencode-improved/edges.list") edgeReplyBytes += reply;
      }
      return result;
    };
    const entry: HostEntry = { id: "local", kind: "local", label: "studio", url: "ws://127.0.0.1:3737/ws" };
    const link = new FakeLink(fake, { status: "online", localServerId: fake.serverId });
    const host = new HostStore("local", () => entry, link);
    try {
      await until(
        () => host.phase() === "ready" && !host.foldersLoading() && host.projects().length > 0,
        "the cold sync",
      );
      await until(() => {
        const roots = host.sessions().filter((session) => !session.parentID && !session.time.archived);
        return roots.length > 0 && roots.every((session) => host.folderIdentity(session.location.directory) !== undefined);
      }, "the folder identities");
      await until(() => host.sessionPermissions(fixtureIds.needsPermission).length > 0, "the pending inputs");
      recording = false;

      const edgeCalls = fake.calls.filter((call) => call.path === "/api/rpc/opencode-improved/edges.list").length;
      const total = requestBytes + replyBytesTotal;
      console.log("COLD_BYTES " + JSON.stringify({ calls, requestBytes, replyBytes: replyBytesTotal, total, edgeCalls, edgeReplyBytes }));
      expect(edgeCalls).toBe(0);
      expect(edgeReplyBytes).toBe(0);
      expect(total).toBeLessThan(100_000);
    } finally {
      host.dispose();
    }
  });
});
