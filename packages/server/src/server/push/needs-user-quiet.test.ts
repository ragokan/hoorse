// A needs_user item is Attention in the Work card and notifies no one: no push for a new item, a repeat, a
// first-sight item, a catch-up or a subagent's. A pending question still pushes. Fake events and a fake
// sender only; no push service is contacted.
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createLogger } from "../logger.js";
import { afterEach, describe, expect, test } from "bun:test";
import type { OpenCodeNativeEvent } from "@hoorse/protocol/opencode";
import { WORK_KEY, type WorkNeed } from "@hoorse/protocol/work";
import { waitFor } from "../../../../../test-utils/bun";
import { createPushNotifications, type PushNotifications, type PushPayload } from "./index.js";

interface FakeSession {
  id: string;
  title?: string;
  parentID?: string;
  location: { directory: string };
  metadata?: Record<string, unknown>;
  time: { created: number; updated: number; archived?: number };
}

function need(id: string, title = "Pick the admin route slug"): WorkNeed {
  return {
    id,
    title,
    detail: "Secret customer detail: token ghp_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    messageID: "msg_1",
    callID: "call_1",
    created: 1_000,
    agent: "build",
  };
}

function record(sessionID: string, needs: WorkNeed[]) {
  return { v: 1, sessionID, rev: 1, links: [], needs };
}

function metadata(sessionID: string, needs: WorkNeed[]) {
  return { [WORK_KEY]: record(sessionID, needs) };
}

const silent = () => createLogger({ level: "silent" });

describe("needs_user items and pushes", () => {
  const homes: string[] = [];
  const pushes: PushNotifications[] = [];

  afterEach(async () => {
    for (const push of pushes.splice(0)) await push.close();
    for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
  });

  /**
   * A daemon push service with a fake bridge and a fake phone sender. `sessions` is what the
   * bridge's session reads answer; tests mutate the map before emitting events.
   */
  function harness(initial: FakeSession[] = []) {
    const home = mkdtempSync(path.join(tmpdir(), "hoorse-work-needs-"));
    homes.push(home);
    const sessions = new Map(initial.map((session) => [session.id, session]));
    const delivered: PushPayload[] = [];
    const phoneSource = {};
    let listener: ((event: OpenCodeNativeEvent) => void) | undefined;
    let sequence = 0;
    const respond = (requestId: string, data: unknown, status = 200) => ({
      type: "opencode.call.response" as const,
      payload: {
        requestId,
        status,
        headers: {},
        error: null,
        body: { encoding: "json" as const, data },
      },
    });
    const notifications = createPushNotifications({
      logger: silent(),
      filePath: path.join(home, "push-tokens.json"),
      opencode: {
        serverId: "needs-host",
        bridge: {
          observeEvents(callback) {
            listener = callback;
            return () => {
              listener = undefined;
            };
          },
          async call(_permissions, request) {
            if (request.path === "/api/session") {
              return respond(request.requestId, { data: [...sessions.values()], cursor: {} });
            }
            if (request.path.endsWith("/sessions.pending.list")) {
              return respond(request.requestId, { output: { permissions: [], forms: [] } });
            }
            if (request.path.endsWith("/sessions.settlement")) {
              return respond(request.requestId, {
                output: { settlement: "subtree-v1", running: false, settled: true },
              });
            }
            if (request.path === "/api/experimental/automation") {
              return respond(request.requestId, { data: [] });
            }
            const parts = request.path.split("/").map(decodeURIComponent);
            if (parts.at(-1) === "message")
              return respond(request.requestId, { data: [], cursor: {} });
            const known = sessions.get(parts.at(-1)!);
            // OpenCode's native answer for a session it does not hold.
            if (!known)
              return respond(
                request.requestId,
                {
                  _tag: "SessionNotFoundError",
                  sessionID: parts.at(-1),
                  message: `Session not found: ${parts.at(-1)}`,
                },
                404,
              );
            return respond(request.requestId, { data: known });
          },
        },
      },
      deliver: async (_tokens, payload) => {
        delivered.push(payload);
      },
    });
    pushes.push(notifications);
    notifications.renew("ExponentPushToken[needs-device]");
    const send = (event: OpenCodeNativeEvent) => listener?.(event);
    const event = (type: string, data: Record<string, unknown>) => {
      send({ id: `evt_need-${sequence++}`, type, data });
    };
    return {
      home,
      notifications,
      sessions,
      delivered,
      /** Runs the catch-up read for the sessions now in `sessions`. */
      async catchUp() {
        const file = path.join(home, "observed-completions.json");
        if (existsSync(file)) rmSync(file);
        event("server.connected", {});
        await waitFor(() => expect(existsSync(file)).toBe(true));
      },
      /** A session.metadata.updated carrying the session's full work metadata. */
      setNeeds(target: FakeSession, needs: WorkNeed[]) {
        target.metadata = metadata(target.id, needs);
        event("session.metadata.updated", { sessionID: target.id, metadata: target.metadata });
      },
      /** A session.metadata.updated with any metadata object (for foreign records). */
      setMetadata(sessionID: string, value: Record<string, unknown>) {
        event("session.metadata.updated", { sessionID, metadata: value });
      },
      /** A pending question of the session. */
      form(sessionID: string) {
        event("form.created", { form: { id: "frm_1", sessionID, metadata: { kind: "question" } } });
      },
      created(entry: FakeSession) {
        sessions.set(entry.id, entry);
        event("session.created", { sessionID: entry.id, info: entry });
      },
      focused(sessionID: string) {
        notifications.heartbeat(phoneSource, {
          deviceType: "mobile",
          appVisible: true,
          focusedSessionID: sessionID,
          lastActivityAt: new Date().toISOString(),
        });
      },
      unfocus() {
        notifications.detach(phoneSource);
      },
    };
  }

  function chat(
    id: string,
    title = "Better Auth reads (#675)",
    needs: WorkNeed[] = [],
  ): FakeSession {
    return {
      id,
      title,
      location: { directory: "/repo/rendair" },
      ...(needs.length ? { metadata: metadata(id, needs) } : {}),
      time: { created: 1, updated: 1 },
    };
  }

  /** A native subagent: a session with a parent, as OpenCode lists it. */
  function subagent(id: string, parentID: string, title: string): FakeSession {
    return { ...chat(id, title), parentID };
  }

  const quiet = () => new Promise((resolve) => setTimeout(resolve, 80));

  test("a needs_user item never pushes: new, repeated, at first sight, on catch-up, or a subagent's", async () => {
    const push = harness([
      chat("ses_a"),
      chat("ses_root", "Root chat"),
      subagent("ses_kid", "ses_root", "Kid chat"),
    ]);
    await push.catchUp();
    // A new item, the same record again and a second item.
    push.setNeeds(push.sessions.get("ses_a")!, [need("need_1")]);
    push.setNeeds(push.sessions.get("ses_a")!, [need("need_1"), need("need_2", "Another need")]);
    // A subagent's stored item and a root's own item.
    push.setNeeds(push.sessions.get("ses_kid")!, [need("need_kid")]);
    push.setNeeds(push.sessions.get("ses_root")!, [need("need_root")]);
    // A session that holds an item at first sight, and an item that appeared while the stream was down.
    push.sessions.set("ses_existing", chat("ses_existing", "Existing chat", [need("need_old")]));
    push.sessions.get("ses_a")!.metadata = metadata("ses_a", [need("need_3")]);
    await push.catchUp();
    // A created session whose info already carries one.
    push.created({ ...chat("ses_new", "New", [need("need_at_create")]) });
    await quiet();
    expect(push.delivered).toEqual([]);
  });

  test("a pending question still pushes under the same conditions: Needs You and the session's title", async () => {
    const push = harness([chat("ses_a")]);
    await push.catchUp();
    push.setNeeds(push.sessions.get("ses_a")!, [need("need_1")]);
    push.form("ses_a");
    await waitFor(() => expect(push.delivered).toHaveLength(1));
    await quiet();
    expect(push.delivered).toEqual([
      {
        title: "Needs You: Better Auth reads (#675)",
        body: "Question asked.",
        data: { serverId: "needs-host", sessionID: "ses_a" },
      },
    ]);
  });
});
