// Needs You pushes: one per newly appearing needs_user item, title "Needs You", body the session
// title only, deduplicated by need id, never for items present at first sight, quiet for a focused
// session. Fake events and a fake sender only; no push service is contacted.
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createLogger } from "../logger.js";
import { afterEach, describe, expect, test } from "bun:test";
import type { OpenCodeNativeEvent } from "@hoorse/protocol/opencode";
import { WORK_KEY, type WorkNeed } from "@hoorse/protocol/work";
import { waitFor } from "../../../../../test-utils/bun";
import { createPushNotifications, type PushNotifications, type PushPayload } from "./index.js";
import { buildNeedsPush, NEEDS_PUSH_TITLE, WorkNeeds } from "./work-needs.js";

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

describe("needs you push", () => {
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

  test("a subagent's stored need never pushes (it has no Work card): none for a child or a grandchild, one for the root's own", async () => {
    const push = harness([
      chat("ses_root", "Root chat"),
      subagent("ses_kid", "ses_root", "Kid chat"),
      subagent("ses_grandkid", "ses_kid", "Grandkid chat"),
    ]);
    await push.catchUp();
    push.setNeeds(push.sessions.get("ses_kid")!, [need("need_kid")]);
    push.setNeeds(push.sessions.get("ses_grandkid")!, [need("need_grandkid")]);
    // The pushes run in order, so the root's arrives after the children's would have.
    push.setNeeds(push.sessions.get("ses_root")!, [need("need_root")]);
    await waitFor(() => expect(push.delivered.length).toBeGreaterThan(0));
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(push.delivered).toEqual([
      {
        title: NEEDS_PUSH_TITLE,
        body: "Root chat",
        data: { serverId: "needs-host", sessionID: "ses_root" },
      },
    ]);
  });

  test("a subagent's need that appeared while the stream was down stays quiet on catch-up too", async () => {
    const push = harness([chat("ses_root", "Root chat"), subagent("ses_kid", "ses_root", "Kid")]);
    await push.catchUp();
    push.sessions.get("ses_kid")!.metadata = metadata("ses_kid", [need("need_kid")]);
    push.sessions.get("ses_root")!.metadata = metadata("ses_root", [need("need_root")]);
    await push.catchUp();
    await waitFor(() => expect(push.delivered.length).toBeGreaterThan(0));
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(push.delivered.map(({ data }) => data?.sessionID)).toEqual(["ses_root"]);
  });

  test("a subagent whose parent is gone has no card to wait on: its need pushes like a root's", async () => {
    const push = harness([subagent("ses_orphan", "ses_gone", "Orphan chat")]);
    await push.catchUp();
    push.setNeeds(push.sessions.get("ses_orphan")!, [need("need_orphan")]);
    await waitFor(() => expect(push.delivered).toHaveLength(1));
    expect(push.delivered[0]).toEqual({
      title: NEEDS_PUSH_TITLE,
      body: "Orphan chat",
      data: { serverId: "needs-host", sessionID: "ses_orphan" },
    });
  });

  test("a new need pushes once: title Needs You, body the session title only, tap data server and session", async () => {
    const push = harness([chat("ses_a")]);
    await push.catchUp();
    const target = push.sessions.get("ses_a")!;
    push.setNeeds(target, [need("need_1")]);
    await waitFor(() => expect(push.delivered).toHaveLength(1));
    expect(push.delivered[0]).toEqual({
      title: NEEDS_PUSH_TITLE,
      body: "Better Auth reads (#675)",
      data: { serverId: "needs-host", sessionID: "ses_a" },
    });
    // Nothing from the item's title or detail stays out of the body (and the whole payload).
    expect(JSON.stringify(push.delivered[0])).not.toContain("Pick the admin route slug");
    expect(JSON.stringify(push.delivered[0])).not.toContain("Secret customer detail");
    expect(JSON.stringify(push.delivered[0])).not.toContain("ghp_");
  });

  test("dedupes by need id: repeated updates and resolution pushes nothing more, a new id pushes once", async () => {
    const push = harness([chat("ses_a")]);
    await push.catchUp();
    const target = push.sessions.get("ses_a")!;
    push.setNeeds(target, [need("need_1")]);
    await waitFor(() => expect(push.delivered).toHaveLength(1));
    // An unrelated write or the same record again carries the same id: no second push.
    push.setNeeds(target, [need("need_1")]);
    push.setMetadata("ses_a", { other: "value" });
    // A second need in the same record pushes, once.
    push.setNeeds(target, [need("need_1"), need("need_2", "Another need")]);
    await waitFor(() => expect(push.delivered).toHaveLength(2));
    // Resolving need_1 pushes nothing; re-adding the same id is not a new appearance.
    push.setNeeds(target, [need("need_2", "Another need")]);
    push.setNeeds(target, [need("need_1"), need("need_2", "Another need")]);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(push.delivered).toHaveLength(2);
  });

  test("items already present when the daemon first sees a session never push", async () => {
    // 1. A session the daemon already knows from catch-up, then a first update with a new item: pushes.
    const push = harness([chat("ses_known")]);
    await push.catchUp();
    // 2. A brand-new session in the inventory, already holding a need at first sight: quiet.
    push.sessions.set("ses_existing", chat("ses_existing", "Existing chat", [need("need_old")]));
    await push.catchUp();
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(push.delivered).toEqual([]);
    // Even a later metadata event re-sending that same old need stays quiet.
    push.setNeeds(push.sessions.get("ses_existing")!, [need("need_old")]);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(push.delivered).toEqual([]);
    // 3. A metadata update naming a session never seen before: its items are its baseline.
    push.sessions.set("ses_unseen", chat("ses_unseen", "Unseen chat"));
    push.setNeeds(push.sessions.get("ses_unseen")!, [need("need_unseen")]);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(push.delivered).toEqual([]);
    // 4. A created session whose info already carries a need: its baseline, quiet.
    push.created({ ...chat("ses_child", "Child", [need("need_at_create")]) });
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(push.delivered).toEqual([]);
    // ...yet a newer item on any known session still pushes.
    push.setNeeds(push.sessions.get("ses_unseen")!, [need("need_unseen"), need("need_later")]);
    await waitFor(() => expect(push.delivered).toHaveLength(1));
    expect(push.delivered[0]!.data?.sessionID).toBe("ses_unseen");
  });

  test("skips the focused session under the existing presence rules and resumes when it is no longer focused", async () => {
    const push = harness([chat("ses_focus"), chat("ses_other")]);
    await push.catchUp();
    push.focused("ses_focus");
    push.setNeeds(push.sessions.get("ses_focus")!, [need("need_focused")]);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(push.delivered).toEqual([]);
    // Another session still pushes while a different one is focused.
    push.setNeeds(push.sessions.get("ses_other")!, [need("need_other")]);
    await waitFor(() => expect(push.delivered).toHaveLength(1));
    expect(push.delivered[0]!.data?.sessionID).toBe("ses_other");
    // Once the focus leaves, a later need on the first session pushes.
    push.unfocus();
    push.setNeeds(push.sessions.get("ses_focus")!, [need("need_focused"), need("need_focused_2")]);
    await waitFor(() => expect(push.delivered).toHaveLength(2));
    expect(push.delivered[1]!.data?.sessionID).toBe("ses_focus");
  });

  test("a need that appeared while the stream was down notifies once on catch-up; a resolved one does not", async () => {
    const push = harness([chat("ses_a")]);
    await push.catchUp();
    // While the stream is down, ses_a gains need_1 and ses_b is brand new with an old need.
    push.sessions.get("ses_a")!.metadata = metadata("ses_a", [need("need_1")]);
    push.sessions.set("ses_b", chat("ses_b", "New while down", [need("need_b")]));
    await push.catchUp();
    await waitFor(() => expect(push.delivered).toHaveLength(1));
    expect(push.delivered[0]).toEqual({
      title: "Needs You",
      body: "Better Auth reads (#675)",
      data: { serverId: "needs-host", sessionID: "ses_a" },
    });
    // A reconnect reads the same needs again and repeats nothing.
    await push.catchUp();
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(push.delivered).toHaveLength(1);
  });

  test("a copied record naming another owner reads as no need; archived sessions stay quiet", async () => {
    const push = harness([chat("ses_owner")]);
    await push.catchUp();
    // The record copied into a child names the parent: no need for the child.
    push.setMetadata("ses_owner", metadata("ses_parent", [need("need_1")]));
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(push.delivered).toEqual([]);
    // An archived session does not push.
    const archived = chat("ses_archived", "Archived chat");
    archived.time.archived = 5;
    push.sessions.set(archived.id, archived);
    push.created(archived);
    push.setNeeds(archived, [need("need_archived")]);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(push.delivered).toEqual([]);
  });

  test("title fallback and redaction: folder name when untitled, secrets redacted, body bounded", async () => {
    const push = harness([chat("ses_a", "")]);
    push.sessions.get("ses_a")!.location = { directory: "/home/alice/code/rendair/" };
    await push.catchUp();
    push.setNeeds(push.sessions.get("ses_a")!, [need("need_1")]);
    await waitFor(() => expect(push.delivered).toHaveLength(1));
    expect(push.delivered[0]!.body).toBe("rendair");

    const secret = buildNeedsPush({
      serverId: "srv",
      sessionID: "ses_x",
      session: {
        title: "Fix auth with token=ghp_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        location: { directory: "/" },
      },
    })!;
    expect(secret.title).toBe("Needs You");
    expect(secret.body).toContain("[redacted]");
    expect(secret.body).not.toContain("ghp_");
    expect(secret.body).not.toContain("alice");
    expect(buildNeedsPush({ serverId: "srv", sessionID: "ses_x", session: {} })!.body).toBe(
      "Untitled session",
    );
    const long = buildNeedsPush({
      serverId: "srv",
      sessionID: "ses_x",
      session: { title: "long ".repeat(200) + "😀".repeat(300) },
    })!;
    expect(
      [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(long.body)].length,
    ).toBeLessThanOrEqual(161);
    expect(Buffer.byteLength(long.body, "utf8")).toBeLessThanOrEqual(768 * 4 + 3);
    expect(long.body.endsWith("…")).toBe(true);
  });

  test("WorkNeeds treats a session's first observation as a quiet baseline", () => {
    const needs = new WorkNeeds();
    // Unknown session: baseline, nothing returned.
    expect(needs.arrived("ses_a", ["need_1"])).toEqual([]);
    // Known session: only ids not seen before.
    expect(needs.arrived("ses_a", ["need_1", "need_2"])).toEqual(["need_2"]);
    expect(needs.arrived("ses_a", ["need_2"])).toEqual([]);
    // The same id on another session is that session's own baseline.
    expect(needs.arrived("ses_b", ["need_1"])).toEqual([]);
    needs.noteSession("ses_c", ["need_c"]);
    expect(needs.arrived("ses_c", ["need_c", "need_d"])).toEqual(["need_d"]);
    expect(needs.arrived("ses_c", ["need_d"])).toEqual([]);
  });

  test("no phone tokens: no push, and the need still does not notify later", async () => {
    const push = harness([chat("ses_a")]);
    await push.catchUp();
    push.notifications.revoke("ExponentPushToken[needs-device]");
    push.setNeeds(push.sessions.get("ses_a")!, [need("need_1")]);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(push.delivered).toEqual([]);
    push.notifications.renew("ExponentPushToken[needs-device]");
    push.setNeeds(push.sessions.get("ses_a")!, [need("need_1")]);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(push.delivered).toEqual([]);
  });
});
