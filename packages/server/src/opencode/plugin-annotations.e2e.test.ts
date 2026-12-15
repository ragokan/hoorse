import { OPENCODE_IMPROVED_ROOT } from "../../../../test-utils/opencode-plugin";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  awaitLocationActivation,
  startOpenCode,
  type OpenCodeService,
} from "../../../../test-utils/opencode";
import { startFakeModel } from "../../../../test-utils/opencode-model";
import type { JsonValue } from "@opencode/client";
import { waitFor } from "../../../../test-utils/bun";
import { OpenCodeBridge, type OpenCodeHandleOptions } from "./index";

let service: OpenCodeService;
let model: ReturnType<typeof startFakeModel>;
let other: string;

beforeEach(async () => {
  model = startFakeModel({ turns: [{ text: "First answer" }, { text: "Second answer" }] });
  service = await startOpenCode({
    config: model.config,
    plugins: [OPENCODE_IMPROVED_ROOT],
  });
  other = join(service.root, "other");
  await mkdir(other);
  await mkdir(join(service.root, "state/opencode"), { recursive: true });
  await writeFile(
    join(service.root, "state/opencode/service.json"),
    JSON.stringify({ url: service.url, password: service.password, pid: service.pid }),
  );
  // The test calls the plugin as the daemon does, after each folder's plugins activate.
  await awaitLocationActivation(service);
  await awaitLocationActivation({ client: service.client, directory: other });
}, 30_000);

afterEach(async () => {
  await service?.stop();
  await model?.stop();
});

async function rpc(method: string, input: JsonValue, directory = service.directory) {
  const reply = await service.client.rpc.call({
    rpcID: "opencode-improved",
    method,
    input,
    location: { directory },
  });
  return reply.output;
}

test("annotation metadata updates arrive on a discovery-only tier-1 subscription", async () => {
  const bridge = new OpenCodeBridge({ endpoint: { url: service.url, password: service.password } });
  const messages: Parameters<OpenCodeHandleOptions["send"]>[0][] = [];
  try {
    await bridge.handle({
      connectionID: "annotations",
      permissions: ["daemon.read", "session.read"],
      message: {
        type: "opencode.events.subscribe.request",
        requestId: "annotations",
        discovery: true,
        folders: [],
        sessions: [],
      },
      send(message) {
        messages.push(message);
      },
    });
    expect(messages[0]).toMatchObject({
      type: "opencode.events.subscribe.response",
      payload: { error: null },
    });
    const session = await service.client.session.create({
      location: { directory: service.directory },
    });
    function events() {
      return messages.flatMap((message) =>
        message.type === "opencode.event" ? message.payload.events : [],
      );
    }
    let readiness = 0;
    await waitFor(async () => {
      await service.client.session.update({
        sessionID: session.id,
        title: `Event readiness ${readiness++}`,
      });
      expect(events().some((event) => event.type === "session.renamed")).toBe(true);
    });
    await rpc(
      "annotations.apply",
      { sessionID: session.id, ops: [{ op: "unread.set", unread: true }] },
      other,
    );
    await waitFor(() => {
      const metadata = events().filter((event) => event.type === "session.metadata.updated");
      expect(metadata).toHaveLength(1);
      expect(metadata[0]?.data).toEqual({
        sessionID: session.id,
        metadata: {
          "opencode-improved": {
            v: 1,
            sessionID: session.id,
            rev: 1,
            unread: { at: expect.any(Number) },
          },
        },
      });
    });
  } finally {
    await bridge.close();
  }
}, 30_000);
