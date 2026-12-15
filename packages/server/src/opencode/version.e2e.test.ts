import { afterAll, beforeAll, expect, test } from "bun:test";
import { TESTED_OPENCODE_VERSION } from "@hoorse/protocol/opencode-version";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { createHostClient } from "@hoorse/client/node";
import type { DaemonClient } from "@hoorse/client/internal/daemon-client";
import type { OpenCodeTunnel } from "@hoorse/client/opencode/tunnel";
import { isolatedOpenCode } from "./test-utils/isolated.js";
import { createTestHoorseDaemon } from "../server/test-utils/hoorse-daemon.js";
import { DaemonProblemStore } from "../server/problem-log/store.js";
import { createRootLogger } from "../server/logger.js";

// The harness's version seam starts a real OpenCode one release below the tested one.
const OLDER = "2.4.5";

let service: Awaited<ReturnType<typeof isolatedOpenCode>>;
let daemon: Awaited<ReturnType<typeof createTestHoorseDaemon>>;
let problems: DaemonProblemStore;
let home: string;
let client: DaemonClient;
let tunnel: OpenCodeTunnel;

beforeAll(async () => {
  service = await isolatedOpenCode({ version: OLDER });
  home = await mkdtemp(join(tmpdir(), "hoorse-version-problems-"));
  problems = new DaemonProblemStore({ hoorseHome: home });
  // The daemon's own logger feeds its problem log, as in a real daemon.
  const logger = createRootLogger(undefined, {
    problemLog: problems,
    destination: { write: () => {} },
  });
  daemon = await createTestHoorseDaemon({
    logger,
    problemLog: problems,
    opencodeBridge: { serviceFile: service.serviceFile },
  });
  client = createHostClient(`127.0.0.1:${daemon.port}`, {
    clientId: randomUUID(),
    reconnect: { enabled: false },
  });
  await client.connect();
  tunnel = client.opencode;
}, 300_000);
afterAll(async () => {
  tunnel?.dispose();
  await client?.close();
  await daemon?.close();
  problems?.close();
  await service?.close();
  if (home) await rm(home, { recursive: true, force: true });
});

function versionProblems() {
  return problems
    .list()
    .daemon.entries.filter((entry) => entry.message.includes("older than the tested"));
}

test("an OpenCode below the tested version refuses changes, keeps reads and logs once", async () => {
  expect(service.version).toBe(OLDER);
  const created = await fetch(new URL("/api/session", service.url), {
    method: "POST",
    headers: { ...service.headers, "content-type": "application/json" },
    body: JSON.stringify({ title: "made natively", location: { directory: service.directory } }),
  }).then((response) => response.json() as Promise<{ data: { id: string } }>);
  const sessionID = created.data.id;

  const read = await tunnel.call({ method: "GET", path: "/api/session" });
  expect(read.status).toBe(200);
  expect(JSON.stringify(read.body)).toContain(sessionID);

  const message = `OpenCode ${OLDER} is older than the tested ${TESTED_OPENCODE_VERSION}. Update OpenCode to make changes.`;
  const mutations = [
    {
      method: "POST" as const,
      path: `/api/session/${sessionID}/prompt`,
      body: { id: `msg_${Date.now().toString(16).padStart(12, "0")}x`, text: "hi" },
    },
    {
      method: "POST" as const,
      path: "/api/session",
      body: { title: "refused", location: { directory: service.directory } },
    },
    { method: "DELETE" as const, path: `/api/session/${sessionID}` },
  ];
  for (const mutation of mutations) {
    const refused = await tunnel.call(mutation).catch((error: unknown) => error);
    expect({ path: mutation.path, refused }).toMatchObject({
      path: mutation.path,
      refused: { code: "version_mismatch", message },
    });
  }
  expect(tunnel.getState().versionMismatch).toBe(message);
  // Nothing reached OpenCode: the session is still there and alone.
  const sessions = await fetch(new URL("/api/session", service.url), {
    headers: service.headers,
  }).then((response) => response.json() as Promise<{ data: { id: string }[] }>);
  expect(sessions.data.map((session) => session.id)).toEqual([sessionID]);

  // One error for this instance, however many calls it refused.
  expect(versionProblems()).toEqual([
    expect.objectContaining({
      level: "error",
      source: "daemon",
      message,
      count: 1,
      contexts: [
        expect.objectContaining({
          fields: expect.objectContaining({ code: "opencode.version.older", version: OLDER }),
        }),
      ],
    }),
  ]);
}, 60_000);
