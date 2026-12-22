import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { isRecord } from "hoorse-oc-plugin/src/shared/record.js";
import { createLogger, type Logger } from "../logger.js";
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import type { OpenCodeNativeEvent } from "@hoorse/protocol/opencode";
import { waitFor } from "../../../../../test-utils/bun";
import { Session } from "../session.js";
import { DaemonConfigStore } from "../daemon-config-store.js";
import { DownloadTokenStore } from "../file-download/token-store.js";
import type { PushAudience, PushNotifications } from "./index.js";
import type { ExpoPushOptions } from "./push-service.js";
import type { SessionOutboundMessage } from "@hoorse/protocol/messages";
import { POOL_RESUME_NAME, POOL_RESUME_PROMPT } from "@hoorse/protocol/pool-resume";

const poolRecovery = {
  id: "aut_recovery",
  sessionID: "root",
  name: POOL_RESUME_NAME,
  trigger: { type: "at", at: "2026-11-14T12:00:00.000Z" },
  action: { type: "prompt", prompt: POOL_RESUME_PROMPT, to: { session: "root" } },
  status: "active",
  nextDueAt: 1_794_528_000_000,
};

async function held(gate: Promise<void> | undefined, signal?: AbortSignal): Promise<void> {
  if (!gate) return;
  if (!signal) return gate;
  const cancelled = Promise.withResolvers<void>();
  const abort = () => cancelled.reject(signal.reason);
  if (signal.aborted) abort();
  else signal.addEventListener("abort", abort, { once: true });
  try {
    await Promise.race([gate, cancelled.promise]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

import {
  buildSessionNotification,
  sessionAssistantPreview,
} from "@hoorse/protocol/session-notification";

import { createPushNotifications, type PushPayload } from "./index.js";

const byText = (a: unknown, b: unknown) => String(a).localeCompare(String(b));

/** The sessions a `sessions.pending.list` request asks about. */
function askedSessions(body: unknown): { id: string; location: { directory: string } }[] {
  if (!isRecord(body) || !isRecord(body.input) || !Array.isArray(body.input.sessions))
    throw new Error("sessions.pending.list request has no sessions");
  return body.input.sessions;
}

describe("push notifications", () => {
  const homes: string[] = [];

  afterEach(() => {
    for (const home of homes.splice(0)) {
      rmSync(home, { recursive: true, force: true });
    }
  });

  function slowPush(
    readGate?: Promise<void>,
    session: {
      title?: string;
      messages?: unknown;
      settled?: () => boolean;
      proofGate?: Promise<void>;
      proof?: () => { status?: number; body?: unknown; throws?: boolean };
      tokens?: boolean;
      expo?: ExpoPushOptions;
      home?: string;
      viewed?: () => number | undefined;
      previewGate?: Promise<void>;
      deliveryReadGate?: Promise<void>;
      logger?: Logger;
      archived?: () => number | undefined;
      deleted?: () => boolean;
      idle?: () => number;
      idleMessage?: (sessionID: string) => string;
      schedules?: { rows?: unknown; status?: number; throws?: boolean };
      /** Titles by session id, over `title`. */
      titles?: Record<string, string>;
      /** Parents by session id, besides `child` under `root`. */
      parents?: Record<string, string>;
      /** Sessions OpenCode answers with its native not-found. */
      missing?: string[];
      /** Sessions with the retired background annotation and parent claim. */
      legacyHelpers?: string[];
      audience?: PushAudience;
    } = {},
  ) {
    const home = session.home ?? mkdtempSync(path.join(tmpdir(), "hoorse-push-queue-"));
    if (!session.home) homes.push(home);
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const reading = Promise.withResolvers<void>();
    const previewing = Promise.withResolvers<void>();
    const idleMessages = new Map<string, string>();
    const deliveries: PushPayload[] = [];
    const deliveredTokens: string[][] = [];
    const desktopDeliveries: PushPayload[] = [];
    const reads: string[] = [];
    const paths: string[] = [];
    const scheduleReads: string[] = [];
    let proofs = 0;
    let listener: ((event: OpenCodeNativeEvent) => void) | undefined;
    let sequence = 0;
    const readCount = (id: string) => reads.filter((read) => read === id).length;
    const deliveredIDs = () => deliveries.map(({ data }) => data?.sessionID);
    async function messageData(target: string, idleOnly: boolean, signal?: AbortSignal) {
      if (idleOnly)
        return {
          data: [
            {
              id: session.idleMessage?.(target) ?? idleMessages.get(target) ?? "msg_test-0",
              type: "idle",
            },
          ],
        };
      previewing.resolve();
      await held(session.previewGate, signal);
      return session.messages ?? { data: [] };
    }
    async function sessionData(id: string, signal?: AbortSignal) {
      reads.push(id);
      if (readCount(id) > 1) await held(session.deliveryReadGate, signal);
      if (reads.length === 1) {
        reading.resolve();
        await readGate;
      }
      return {
        data: {
          id,
          parentID: session.parents?.[id] ?? (id === "child" ? "root" : null),
          title: session.titles?.[id] ?? session.title,
          ...(session.legacyHelpers?.includes(id)
            ? {
                metadata: {
                  "opencode-improved": {
                    v: 1,
                    sessionID: id,
                    rev: 1,
                    background: true,
                    parent: { hostID: "oc-source", sessionID: "root", depth: 1 },
                  },
                },
              }
            : {}),
          time: {
            busy: 1,
            idle: session.idle?.() ?? 10,
            viewed: session.viewed?.(),
            archived: session.archived?.(),
          },
        },
      };
    }
    function scheduleResponse(requestId: string, sessionID: string | string[] | undefined) {
      paths.push("/api/experimental/automation");
      scheduleReads.push(typeof sessionID === "string" ? sessionID : "");
      if (session.schedules?.throws) throw new Error("Schedule transport unavailable");
      return {
        type: "opencode.call.response" as const,
        payload: {
          requestId,
          status: session.schedules?.status ?? 200,
          headers: {},
          error: null,
          body: { encoding: "json" as const, data: { data: session.schedules?.rows ?? [] } },
        },
      };
    }
    async function settlementResponse(requestId: string, signal?: AbortSignal) {
      proofs++;
      await held(session.proofGate, signal);
      const answer = session.proof?.();
      if (answer?.throws) throw new Error("Settlement transport unavailable");
      return {
        type: "opencode.call.response" as const,
        payload: {
          requestId,
          status: answer?.status ?? 200,
          headers: {},
          error: null,
          body: {
            encoding: "json" as const,
            data: answer?.body ?? {
              output: {
                settlement: "subtree-v1",
                running: !(session.settled?.() ?? true),
                settled: session.settled?.() ?? true,
              },
            },
          },
        },
      };
    }
    const notifications = createPushNotifications({
      logger: session.logger ?? createLogger({ level: "silent" }),
      filePath: path.join(home, "push-tokens.json"),
      expo: session.expo,
      opencode: {
        serverId: "queue-host",
        bridge: {
          observeEvents(callback) {
            listener = callback;
            return () => {
              listener = undefined;
            };
          },
          async call(_permissions, request, signal) {
            if (request.path === "/api/experimental/automation") {
              return scheduleResponse(request.requestId, request.query?.sessionID);
            }
            if (request.path.endsWith("/sessions.settlement"))
              return settlementResponse(request.requestId, signal);
            paths.push(request.path);
            const messages = request.path.endsWith("/message");
            const idleOnly = request.query?.type === "idle";
            const id = decodeURIComponent(request.path.split("/").at(-1)!);
            if (!messages && session.missing?.includes(id))
              return {
                type: "opencode.call.response",
                payload: {
                  requestId: request.requestId,
                  status: 404,
                  headers: {},
                  error: null,
                  body: {
                    encoding: "json",
                    data: {
                      _tag: "SessionNotFoundError",
                      sessionID: id,
                      message: `Session not found: ${id}`,
                    },
                  },
                },
              };
            const target = messages ? decodeURIComponent(request.path.split("/").at(-2)!) : id;
            const data = messages
              ? await messageData(target, idleOnly, signal)
              : await sessionData(id, signal);
            return {
              type: "opencode.call.response",
              payload: {
                requestId: request.requestId,
                status: !messages && session.deleted?.() ? 404 : 200,
                headers: {},
                error: null,
                body: {
                  encoding: "json",
                  data,
                },
              },
            };
          },
        },
      },
      ...(session.audience ? { audience: session.audience } : {}),
      deliver: session.expo
        ? undefined
        : async (tokens, payload) => {
            deliveredTokens.push(tokens);
            deliveries.push(payload);
            if (deliveries.length === 1) {
              started.resolve();
              await release.promise;
            }
          },
    });
    if (session.tokens !== false) notifications.renew("ExponentPushToken[queue-device]");
    return {
      notifications,
      [Symbol.asyncDispose]: () => notifications.close(),
      home,
      desktop: desktopDeliveries,
      desktopSource: {},
      deliveries,
      deliveredTokens,
      reads,
      readCount,
      deliveredIDs,
      paths,
      scheduleReads,
      proofs: () => proofs,
      started: started.promise,
      reading: reading.promise,
      previewing: previewing.promise,
      release: release.resolve,
      emit(type: string, sessionID: string, details: Record<string, unknown> = {}) {
        const eventID = `evt_test-${sequence++}`;
        if (type === "session.execution.succeeded")
          idleMessages.set(sessionID, `msg_${eventID.slice(4)}`);
        listener?.({
          id: eventID,
          type,
          data:
            type === "form.created"
              ? { form: { sessionID, ...details } }
              : { sessionID, ...details },
        });
      },
    };
  }

  test("with an audience, only its people's phones hear about a session, and others' presence suppresses nothing", async () => {
    // Sam hears about "root"; Alex is focused on it in a browser, which would suppress the phone for a single owner.
    await using push = slowPush(undefined, {
      tokens: false,
      audience: async (sessionID) => (principal) =>
        principal === (sessionID === "root" ? "sam" : "alex"),
    });
    push.notifications.renew("ExponentPushToken[sam]", "sam");
    push.notifications.renew("ExponentPushToken[alex]", "alex");
    push.notifications.renew("ExponentPushToken[nobody]");
    push.notifications.heartbeat(
      {},
      {
        deviceType: "web",
        lastActivityAt: new Date().toISOString(),
        appVisible: true,
        focusedSessionID: "root",
        completionNotifications: true,
      },
      async () => true,
      "alex",
    );
    push.release();
    push.emit("permission.asked", "root");
    await waitFor(() => expect(push.deliveries).toHaveLength(1));
    expect(push.deliveredTokens).toEqual([["ExponentPushToken[sam]"]]);
    push.emit("permission.asked", "other");
    await Bun.sleep(100);
    // Alex is present for "other", so it waits for the browser instead of paging a phone.
    expect(push.deliveredTokens).toEqual([["ExponentPushToken[sam]"]]);
  });

  test("events after notification restore do no promise work per native event", async () => {
    await using push = slowPush();
    push.emit("session.execution.failed", "root");
    await push.started;
    push.release();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const then = spyOn(Promise.prototype, "then");
    let calls = 0;
    try {
      for (let n = 0; n < 1_000; n++) push.emit("session.text.delta", "root");
    } finally {
      calls = then.mock.calls.length;
      then.mockRestore();
    }
    expect(calls).toBe(0);
  });

  test.each(["new execution", "shutdown", "unexpected abort"])(
    "reports only unexpected errors during a completion delivery read: %s",
    async (outcome) => {
      const gate = Promise.withResolvers<void>();
      const errors: string[] = [];
      const logger = createLogger({ level: "error" }, { write: (line) => errors.push(line) });
      const push = slowPush(undefined, { deliveryReadGate: gate.promise, logger });
      push.release();
      try {
        push.emit("session.execution.succeeded", "root");
        await waitFor(() => expect(push.readCount("root")).toBe(2));
        if (outcome === "new execution") {
          push.emit("session.execution.started", "root");
          push.emit("permission.asked", "input");
          await push.started;
          expect(push.deliveredIDs()).toEqual(["input"]);
        } else if (outcome === "unexpected abort") {
          gate.reject(new DOMException("The operation was aborted.", "AbortError"));
          await waitFor(() => expect(errors).toHaveLength(1));
          expect(errors[0]).toContain("Failed to send OpenCode session push");
        }
        await push.notifications.close();
        expect(errors).toHaveLength(outcome === "unexpected abort" ? 1 : 0);
        expect(push.deliveredIDs()).not.toContain("root");
      } finally {
        gate.resolve();
        await push.notifications.close();
      }
    },
  );

  test.each([
    { type: "provider.unknown", message: "cc-proxy: all accounts are spent; retry in 120 seconds" },
    { type: "provider.unknown", message: "A newly worded provider failure" },
  ])("suppresses failure delivery for native owned recovery even with error %j", async (error) => {
    await using push = slowPush(undefined, { schedules: { rows: [poolRecovery] } });
    push.release();
    push.emit("session.execution.failed", "root", { error });
    push.emit("permission.asked", "input");
    await waitFor(() => expect(push.deliveredIDs()).toContain("input"));
    await push.notifications.close();
    expect(push.deliveredIDs()).toEqual(["input"]);
    expect(push.scheduleReads).toEqual(["root"]);
  });

  test.each([
    { name: "empty list", rows: [] },
    { name: "unowned name", rows: [{ ...poolRecovery, name: "My schedule" }] },
    { name: "unowned action", rows: [{ ...poolRecovery, action: { type: "shell" } }] },
    {
      name: "unowned prompt",
      rows: [{ ...poolRecovery, action: { type: "prompt", prompt: "Resume" } }],
    },
    { name: "other session", rows: [{ ...poolRecovery, sessionID: "other" }] },
    { name: "done row", rows: [{ ...poolRecovery, status: "done" }] },
    { name: "paused row", rows: [{ ...poolRecovery, status: "paused" }] },
    { name: "empty ID", rows: [{ ...poolRecovery, id: "" }] },
    { name: "missing deadline", rows: [{ ...poolRecovery, nextDueAt: null }] },
    { name: "string deadline", rows: [{ ...poolRecovery, nextDueAt: "1794528000000" }] },
    { name: "unsafe deadline", rows: [{ ...poolRecovery, nextDueAt: 8_640_000_000_000_001 }] },
    { name: "malformed list", rows: { data: [poolRecovery] } },
    { name: "disabled schedules", rows: [poolRecovery], status: 400 },
    { name: "unsupported schedules", rows: [poolRecovery], status: 404 },
    { name: "forbidden schedules", rows: [poolRecovery], status: 403 },
    { name: "unavailable schedules", rows: [poolRecovery], status: 503 },
    { name: "failed read", rows: [poolRecovery], throws: true },
  ])("preserves usage-limited and generic failure fallback for $name", async (schedules) => {
    for (const usageLimited of [false, true]) {
      await using push = slowPush(undefined, { schedules });
      push.release();
      push.emit("session.execution.failed", "root", {
        error: {
          type: "provider.unknown",
          message: usageLimited
            ? "cc-proxy: all accounts are spent; retry in 120 seconds"
            : "Provider error password=error-secret",
        },
      });
      await push.started;
      await push.notifications.close();
      expect(push.deliveries).toEqual([
        {
          title: usageLimited
            ? "Usage limited: Untitled session"
            : "Session failed: Untitled session",
          body: usageLimited
            ? "Usage limit reached. Try again after capacity resets."
            : "Encountered an error.",
          data: { serverId: "queue-host", sessionID: "root" },
        },
      ]);
      expect(push.scheduleReads).toEqual(["root"]);
    }
  });

  test.each(["session.execution.succeeded", "permission.asked", "form.created"])(
    "an owned recovery never suppresses %s or adds schedule reads to it",
    async (type) => {
      await using push = slowPush(undefined, { schedules: { rows: [poolRecovery] } });
      push.release();
      push.emit(type, "root");
      await push.started;
      await push.notifications.close();
      expect(push.deliveredIDs()).toEqual(["root"]);
      expect(push.scheduleReads).toEqual([]);
    },
  );

  function desktop(push: ReturnType<typeof slowPush>, lastActivityAt = new Date().toISOString()) {
    push.notifications.heartbeat(
      push.desktopSource,
      {
        deviceType: "web",
        lastActivityAt,
        appVisible: true,
        completionNotifications: true,
      },
      async (message) => {
        push.desktop.push(message.payload.notification);
        return true;
      },
    );
  }

  test.each(["phone", "desktop"] as const)(
    "a %s completion notifies once until the notified idle is viewed",
    async (recipient) => {
      let idle = 0;
      let viewed: number | undefined;
      await using push = slowPush(undefined, { idle: () => idle, viewed: () => viewed });
      push.release();
      if (recipient === "desktop") desktop(push);
      const deliveries = recipient === "desktop" ? push.desktop : push.deliveries;
      async function finish(at: number) {
        const reads = push.readCount("root");
        idle = at;
        push.emit("session.execution.started", "root");
        push.emit("session.execution.succeeded", "root");
        await waitFor(() => {
          expect(push.readCount("root")).toBeGreaterThan(reads);
          expect(
            JSON.parse(readFileSync(path.join(push.home, "pending-completions.json"), "utf8")),
          ).toEqual([]);
        });
      }
      await finish(10);
      expect(deliveries).toHaveLength(1);
      await finish(20);
      expect(deliveries).toHaveLength(1);
      viewed = 9;
      await finish(30);
      expect(deliveries).toHaveLength(1);
      // No viewed event is needed. Reading the notified finish rearms delivery, even when
      // subsequent, unnotified finishes are newer than the watermark.
      viewed = 10;
      await finish(40);
      expect(deliveries).toHaveLength(2);
      await finish(50);
      expect(deliveries).toHaveLength(2);
    },
  );

  test("a finish suppressed by focus does not spend the notification", async () => {
    let idle = 10;
    await using push = slowPush(undefined, { idle: () => idle });
    const source = {};
    push.release();
    push.notifications.heartbeat(source, {
      deviceType: "mobile",
      focusedSessionID: "root",
      appVisible: true,
      lastActivityAt: new Date().toISOString(),
    });
    // Delivered before the focused finish, so the harness is proven to deliver finishes.
    push.emit("session.execution.succeeded", "other");
    await waitFor(() => expect(push.deliveredIDs()).toEqual(["other"]));
    // No event after this: a later event aborts its attempt, and its retry waits a second.
    push.emit("session.execution.succeeded", "root");
    // Long enough for a finish that focus lets through to land.
    await Bun.sleep(500);
    expect(push.deliveredIDs()).toEqual(["other"]);
    push.notifications.detach(source);
    idle = 20;
    push.emit("session.execution.succeeded", "root");
    await waitFor(() => expect(push.deliveredIDs()).toEqual(["other", "root"]));
  });

  test("a finish only spends the phone notification when Expo accepts it", async () => {
    let requests = 0;
    let idle = 0;
    const expo = Bun.serve({
      development: true,
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        switch (++requests) {
          case 1:
            return Response.json({ errors: [] }, { status: 503 });
          case 2:
            return Response.json({ data: [{ status: "error" }] });
          default:
            return Response.json({ data: [{ status: "ok" }] });
        }
      },
    });
    const push = slowPush(undefined, {
      idle: () => idle,
      expo: { baseUrl: `http://127.0.0.1:${expo.port}` },
    });
    try {
      for (const expectedRequests of [1, 2, 3, 3]) {
        const reads = push.readCount("root");
        idle += 10;
        push.emit("session.execution.succeeded", "root");
        await waitFor(() => {
          expect(push.readCount("root")).toBeGreaterThan(reads);
          expect(
            JSON.parse(readFileSync(path.join(push.home, "pending-completions.json"), "utf8")),
          ).toEqual([]);
        });
        expect(requests).toBe(expectedRequests);
      }
    } finally {
      await push.notifications.close();
      await expo.stop(true);
    }
  });

  test("an unread completion never suppresses a failure, permission, or form", async () => {
    await using push = slowPush();
    push.release();
    push.emit("session.execution.succeeded", "root");
    await push.started;
    for (const [type, count] of [
      ["session.execution.failed", 2],
      ["permission.asked", 3],
      ["form.created", 4],
    ] as const) {
      push.emit(type, "root");
      await waitFor(() => expect(push.deliveries).toHaveLength(count));
    }
    expect(push.deliveries.map(({ body }) => body)).toEqual([
      "Session completed.",
      "Encountered an error.",
      "Permission requested.",
      "Question asked.",
    ]);
  });

  test.each([false, true])(
    "N1: an idle connected desktop remains a recipient (phone: %s)",
    async (tokens) => {
      await using push = slowPush(undefined, { tokens });
      push.release();
      desktop(push, new Date(Date.now() - 240_000).toISOString());
      push.emit("session.execution.succeeded", "root");
      await waitFor(() => expect(push.desktop).toHaveLength(1), { timeout: 1_500 });
      await waitFor(() => expect(push.deliveries).toHaveLength(tokens ? 1 : 0));
    },
  );

  test("N2: admission behind an uncertain proof survives shutdown before identity capture", async () => {
    const gate = Promise.withResolvers<void>();
    const first = slowPush(undefined, { proofGate: gate.promise, settled: () => false });
    first.release();
    let next: ReturnType<typeof slowPush> | undefined;
    try {
      first.emit("session.execution.succeeded", "A");
      await waitFor(() => expect(first.proofs()).toBe(1));
      first.emit("session.execution.succeeded", "B");
      const closing = first.notifications.close();
      const promptClose = await Promise.race([
        closing.then(() => true),
        Bun.sleep(200).then(() => false),
      ]);
      await closing;
      expect(
        JSON.parse(readFileSync(path.join(first.home, "pending-completions.json"), "utf8")),
      ).toContainEqual(expect.objectContaining({ sessionID: "B", turn: "evt_test-1" }));
      next = slowPush(undefined, {
        home: first.home,
        idleMessage: (id) => (id === "B" ? "msg_test-1" : "msg_test-0"),
      });
      next.release();
      const recovered = next;
      await waitFor(() => expect(recovered.deliveredIDs()).toContain("B"), { timeout: 2_000 });
      expect(promptClose).toBe(true);
      expect(
        recovered.deliveries.filter((payload) => payload.data?.sessionID === "B"),
      ).toHaveLength(1);
      await waitFor(() => expect(recovered.deliveredIDs().sort(byText)).toEqual(["A", "B"]));
    } finally {
      gate.resolve();
      await first.notifications.close();
      await next?.notifications.close();
    }
  });

  test("N3: revoked source presence cannot acknowledge an unsent completion and recovers on phone", async () => {
    const first = slowPush(undefined, { tokens: false });
    first.release();
    const outbound: SessionOutboundMessage[] = [];
    let sendDesktop: Parameters<PushNotifications["heartbeat"]>[2];
    const detached: object[] = [];
    const session = new Session({
      clientId: "revoked-desktop",
      hoorseHome: first.home,
      logger: createLogger({ level: "silent" }),
      downloadTokenStore: new DownloadTokenStore({ ttlMs: 60_000 }),
      daemonConfigStore: new DaemonConfigStore(first.home, {}),
      pushNotifications: {
        ...first.notifications,
        heartbeat(source, heartbeat, send) {
          sendDesktop = send;
          first.notifications.heartbeat(source, heartbeat, send);
        },
        detach(source) {
          detached.push(source);
          first.notifications.detach(source);
        },
      },
      onMessage(message) {
        outbound.push(message);
      },
      async onMessageToSource(_source, message) {
        outbound.push(message);
      },
    });
    const source = {};
    session.attachClientSource(source);
    let next: ReturnType<typeof slowPush> | undefined;
    try {
      await session.handleMessage(
        {
          type: "client_heartbeat",
          deviceType: "web",
          appVisible: true,
          lastActivityAt: new Date().toISOString(),
          completionNotifications: true,
        },
        source,
      );
      const message = {
        type: "notifications.completion",
        payload: {
          turnId: "[1,10]",
          notification: {
            title: "Session completed",
            body: "Session completed.",
            data: { serverId: "queue-host", sessionID: "root" },
          },
        },
      } as const;
      await sendDesktop?.(message);
      expect(outbound).toContainEqual(message);
      outbound.length = 0;
      session.setPermissions(["daemon.read"]);
      expect(detached).toEqual([source]);
      expect(await sendDesktop?.(message)).toBe(false);
      first.emit("session.execution.succeeded", "root");
      await first.notifications.close();
      expect(outbound.filter((item) => item.type === "notifications.completion")).toEqual([]);
      expect(
        JSON.parse(readFileSync(path.join(first.home, "pending-completions.json"), "utf8")),
      ).toContainEqual(expect.objectContaining({ sessionID: "root" }));
      next = slowPush(undefined, { home: first.home });
      next.release();
      const recovered = next;
      await waitFor(() => expect(recovered.deliveries).toHaveLength(1));
    } finally {
      await session.cleanup();
      await first.notifications.close();
      await next?.notifications.close();
    }
  });

  test("N3: a refused desktop send retains the completion until an eligible phone arrives", async () => {
    await using push = slowPush(undefined, { tokens: false });
    let refusals = 0;
    push.release();
    push.notifications.heartbeat(
      {},
      {
        deviceType: "web",
        lastActivityAt: new Date().toISOString(),
        appVisible: true,
        completionNotifications: true,
      },
      async () => {
        refusals++;
        return false;
      },
    );
    push.emit("session.execution.succeeded", "root");
    await waitFor(() => expect(refusals).toBe(1));
    expect(
      JSON.parse(readFileSync(path.join(push.home, "pending-completions.json"), "utf8")),
    ).toHaveLength(1);
    push.notifications.renew("ExponentPushToken[queue-device]");
    await waitFor(() => expect(push.deliveries).toHaveLength(1), { timeout: 2_000 });
    expect(push.desktop).toEqual([]);
    expect(refusals).toBe(1);
    await waitFor(() =>
      expect(
        JSON.parse(readFileSync(path.join(push.home, "pending-completions.json"), "utf8")),
      ).toEqual([]),
    );
  });

  test("N4: a stalled optional preview falls back within its own budget", async () => {
    const gate = Promise.withResolvers<void>();
    const push = slowPush(undefined, { tokens: false, previewGate: gate.promise });
    push.release();
    desktop(push);
    try {
      push.emit("session.execution.succeeded", "root");
      await waitFor(() => expect(push.desktop).toHaveLength(1), { timeout: 2_000 });
      expect(push.desktop[0]?.body).toBe("Session completed.");
    } finally {
      gate.resolve();
      await push.notifications.close();
    }
  });

  test("N4: abort during preview retains the outbox for restart", async () => {
    const gate = Promise.withResolvers<void>();
    const first = slowPush(undefined, { tokens: false, previewGate: gate.promise });
    first.release();
    desktop(first);
    let next: ReturnType<typeof slowPush> | undefined;
    try {
      first.emit("session.execution.succeeded", "root");
      await first.previewing;
      await first.notifications.close();
      expect(first.desktop).toEqual([]);
      expect(
        JSON.parse(readFileSync(path.join(first.home, "pending-completions.json"), "utf8")),
      ).toContainEqual(expect.objectContaining({ sessionID: "root" }));
      next = slowPush(undefined, { home: first.home, tokens: false });
      next.release();
      desktop(next);
      const recovered = next;
      await waitFor(() => expect(recovered.desktop).toHaveLength(1));
    } finally {
      gate.resolve();
      await first.notifications.close();
      await next?.notifications.close();
    }
  });

  test("N4: a release deadline retains the record and retries after native reads recover", async () => {
    const gate = Promise.withResolvers<void>();
    const first = slowPush(undefined, { tokens: false, deliveryReadGate: gate.promise });
    first.release();
    desktop(first);
    let next: ReturnType<typeof slowPush> | undefined;
    try {
      first.emit("session.execution.succeeded", "root");
      await waitFor(() => expect(first.readCount("root")).toBe(2));
      await waitFor(() => expect(first.readCount("root")).toBeGreaterThan(2), { timeout: 7_000 });
      expect(first.desktop).toEqual([]);
      await first.notifications.close();
      expect(
        JSON.parse(readFileSync(path.join(first.home, "pending-completions.json"), "utf8")),
      ).toHaveLength(1);
      next = slowPush(undefined, { home: first.home, tokens: false });
      next.release();
      desktop(next);
      const recovered = next;
      await waitFor(() => expect(recovered.desktop).toHaveLength(1));
    } finally {
      gate.resolve();
      await first.notifications.close();
      await next?.notifications.close();
    }
  });

  test.each(["viewed", "archived", "deleted", "turn"])(
    "N4: the final native %s state is checked after preview",
    async (kind) => {
      const gate = Promise.withResolvers<void>();
      let changed = false;
      const push = slowPush(undefined, {
        tokens: false,
        previewGate: gate.promise,
        viewed: () => (changed && kind === "viewed" ? 10 : undefined),
        archived: () => (changed && kind === "archived" ? 20 : undefined),
        deleted: () => changed && kind === "deleted",
        idle: () => (changed && kind === "turn" ? 20 : 10),
      });
      push.release();
      desktop(push);
      try {
        push.emit("session.execution.succeeded", "root");
        await push.previewing;
        changed = true;
        gate.resolve();
        await waitFor(() =>
          expect(
            JSON.parse(readFileSync(path.join(push.home, "pending-completions.json"), "utf8")),
          ).toEqual([]),
        );
        expect(push.desktop).toEqual([]);
      } finally {
        gate.resolve();
        await push.notifications.close();
      }
    },
  );
  test("a new browser without an OS sender does not suppress phone completion", async () => {
    await using push = slowPush();
    push.release();
    push.notifications.heartbeat(
      {},
      {
        deviceType: "web",
        appVisible: true,
        lastActivityAt: new Date().toISOString(),
        completionNotifications: false,
      },
    );
    push.emit("session.execution.succeeded", "root");
    await waitFor(() => expect(push.deliveries).toHaveLength(1));
  });
  test("daemon desktop delivery reads the bounded native message preview on the session route", async () => {
    await using push = slowPush(undefined, {
      messages: {
        data: [
          { id: "msg_test-0", type: "idle" },
          {
            id: "msg_reply",
            type: "assistant",
            content: [{ type: "text", text: "A bounded local preview" }],
          },
        ],
      },
    });
    push.release();
    desktop(push);
    push.emit("session.execution.succeeded", "root");
    await waitFor(() => expect(push.desktop).toHaveLength(1));
    expect(push.desktop[0]?.body).toBe("A bounded local preview");
    expect(push.paths).toContain("/api/session/root/message");
    expect(push.deliveries).toEqual([]);
  });
  test.each(["connects", "leaves"])(
    "daemon retains completion when desktop %s before settlement",
    async (handoff) => {
      let settled = false;
      await using push = slowPush(undefined, { settled: () => settled });
      push.release();
      if (handoff === "leaves") desktop(push);
      push.emit("session.execution.succeeded", "root");
      await waitFor(() => expect(push.proofs()).toBeGreaterThan(0));
      if (handoff === "connects") desktop(push);
      else push.notifications.detach(push.desktopSource);
      settled = true;
      push.emit("session.execution.succeeded", "child");
      await waitFor(() => expect(push.deliveries.length + push.desktop.length).toBe(1), {
        timeout: 2_000,
      });
      expect(push.desktop).toHaveLength(handoff === "connects" ? 1 : 0);
      expect(push.deliveries).toHaveLength(handoff === "leaves" ? 1 : 0);
    },
  );
  test("a missed viewed event is reconciled before releasing retained completion", async () => {
    let settled = false;
    let viewed: number | undefined;
    await using push = slowPush(undefined, { settled: () => settled, viewed: () => viewed });
    push.release();
    push.emit("session.execution.succeeded", "root");
    await waitFor(() => expect(push.proofs()).toBe(1));
    viewed = 10;
    settled = true;
    push.emit("session.execution.succeeded", "child");
    await waitFor(() => expect(push.reads.lastIndexOf("root")).toBeGreaterThan(0), {
      timeout: 2_000,
    });
    await push.notifications.close();
    expect(push.deliveries).toEqual([]);
  });

  test("a native viewed watermark advancing during proof prevents the ready send", async () => {
    let viewed: number | undefined;
    const gate = Promise.withResolvers<void>();
    const push = slowPush(undefined, { proofGate: gate.promise, viewed: () => viewed });
    push.release();
    try {
      push.emit("session.execution.succeeded", "root");
      await waitFor(() => expect(push.proofs()).toBe(1));
      viewed = 10;
      gate.resolve();
      await waitFor(() => expect(push.reads.lastIndexOf("root")).toBeGreaterThan(0));
      await push.notifications.close();
      expect(push.deliveries).toEqual([]);
    } finally {
      gate.resolve();
      await push.notifications.close();
    }
  });

  test.each([
    ["an internal HTTP 500", { status: 500, body: { _tag: "RpcError", type: "rpc.internal" } }],
    [
      "an HTTP 500 with a success-shaped body",
      {
        status: 500,
        body: { output: { settlement: "subtree-v1", running: false, settled: true } },
      },
    ],
    ...["deadline", "session_missing"].map(
      (reason) =>
        [
          `classified unknown (${reason})`,
          {
            body: { output: { settlement: "subtree-v1", running: false, settled: false, reason } },
          },
        ] as const,
    ),
    ["a malformed proof", { body: { output: { settlement: "subtree-v1", settled: true } } }],
    ["a thrown transport failure", { throws: true }],
  ] as const)("%s retains completion and retries without another event", async (_name, failure) => {
    let recovered = false;
    await using push = slowPush(undefined, { proof: () => (recovered ? {} : failure) });
    push.release();
    push.emit("session.execution.succeeded", "root");
    await waitFor(() => expect(push.proofs()).toBe(1));
    expect(push.deliveries).toEqual([]);
    expect(
      JSON.parse(readFileSync(path.join(push.home, "pending-completions.json"), "utf8")),
    ).toEqual([{ sessionID: "root", turn: "[1,10]", createdAt: expect.any(Number) }]);
    recovered = true;
    await waitFor(() => expect(push.deliveries).toHaveLength(1), { timeout: 3_000 });
    expect(push.proofs()).toBeGreaterThan(1);
    await waitFor(() =>
      expect(
        JSON.parse(readFileSync(path.join(push.home, "pending-completions.json"), "utf8")),
      ).toEqual([]),
    );
    expect(push.deliveredIDs()).toEqual(["root"]);
  });

  // The plugin's answer once a session has been idle five minutes with nothing but shell commands left.
  const commandsLeft = (commands: number) => ({
    body: { output: { settlement: "subtree-v1", running: true, settled: false, commands } },
  });

  test("with only shell commands left the finished notification goes out once and says so", async () => {
    let commands = 0;
    await using push = slowPush(undefined, {
      title: "Dev",
      proof: () => (commands ? commandsLeft(commands) : {}),
      settled: () => false,
    });
    push.release();
    push.emit("session.execution.succeeded", "root");
    await waitFor(() => expect(push.proofs()).toBe(1));
    expect(push.deliveries).toEqual([]);
    commands = 1;
    await waitFor(() => expect(push.deliveries).toHaveLength(1), { timeout: 3_000 });
    expect(push.deliveries[0]).toMatchObject({
      title: "Session completed: Dev",
      body: "1 command still running",
    });
    expect(
      JSON.parse(readFileSync(path.join(push.home, "pending-completions.json"), "utf8")),
    ).toEqual([]);
    const proofs = push.proofs();
    push.emit("session.execution.succeeded", "child");
    await push.notifications.close();
    expect(push.deliveredIDs()).toEqual(["root"]);
    expect(push.proofs()).toBe(proofs);
  });

  test("the desktop notification says how many commands still run, in place of the reply", async () => {
    await using push = slowPush(undefined, {
      tokens: false,
      proof: () => commandsLeft(2),
      messages: {
        data: [
          { id: "msg_test-0", type: "idle" },
          { id: "msg_reply", type: "assistant", content: [{ type: "text", text: "A reply" }] },
        ],
      },
    });
    desktop(push);
    push.emit("session.execution.succeeded", "root");
    await waitFor(() => expect(push.desktop).toHaveLength(1));
    expect(push.desktop[0]?.body).toBe("2 commands still running");
  });

  test("a restart neither loses nor repeats the notification of a session with commands left", async () => {
    // Still within the five minutes when the daemon stops.
    const first = slowPush(undefined, { settled: () => false });
    first.release();
    first.emit("session.execution.succeeded", "root");
    await waitFor(() => expect(first.proofs()).toBe(1));
    await first.notifications.close();
    expect(first.deliveries).toEqual([]);

    const second = slowPush(undefined, { home: first.home, proof: () => commandsLeft(1) });
    second.release();
    try {
      await waitFor(() => expect(second.deliveries).toHaveLength(1), { timeout: 3_000 });
      expect(second.deliveries[0]?.body).toBe("1 command still running");
    } finally {
      await second.notifications.close();
    }

    const third = slowPush(undefined, { home: first.home, proof: () => commandsLeft(1) });
    third.release();
    await third.notifications.close();
    expect(third.proofs()).toBe(0);
    expect(third.deliveries).toEqual([]);
  });

  test("a new parent turn cancels a saved completion instead of delivering it on child settlement", async () => {
    let settled = false;
    await using push = slowPush(undefined, { settled: () => settled });
    push.release();
    push.emit("session.execution.succeeded", "root");
    await waitFor(() => expect(push.proofs()).toBe(1));
    push.emit("session.execution.started", "root");
    settled = true;
    push.emit("session.execution.succeeded", "child");
    await push.notifications.close();
    expect(push.deliveries).toEqual([]);
  });

  test("a slow proof does not delay input notifications", async () => {
    const gate = Promise.withResolvers<void>();
    const push = slowPush(undefined, { proofGate: gate.promise });
    push.release();
    try {
      push.emit("session.execution.succeeded", "root");
      await waitFor(() => expect(push.proofs()).toBe(1));
      push.emit("permission.asked", "input");
      await waitFor(() => expect(push.deliveries[0]?.data?.sessionID).toBe("input"), {
        timeout: 200,
      });
    } finally {
      gate.resolve();
      await push.notifications.close();
    }
  });

  test("no active recipient persists admission identity without settlement reads", async () => {
    const push = slowPush(undefined, { tokens: false });
    push.emit("session.execution.succeeded", "root");
    await push.notifications.close();
    expect(push.proofs()).toBe(0);
    expect(push.reads).toEqual(["root"]);
    expect(
      JSON.parse(readFileSync(path.join(push.home, "pending-completions.json"), "utf8")),
    ).toEqual([{ sessionID: "root", turn: "evt_test-0", createdAt: expect.any(Number) }]);
    expect(push.deliveries).toEqual([]);
  });

  test("a completion captured without recipients survives restart for a later desktop", async () => {
    const first = slowPush(undefined, { tokens: false });
    first.release();
    first.emit("session.execution.succeeded", "root");
    await first.notifications.close();
    const next = slowPush(undefined, { home: first.home, tokens: false });
    next.release();
    desktop(next);
    try {
      await waitFor(() => expect(next.desktop).toHaveLength(1), { timeout: 2_000 });
      expect(next.deliveries).toEqual([]);
    } finally {
      await next.notifications.close();
    }
  });

  test("completion waits for the next parent finish with settled descendants; input still notifies", async () => {
    let settled = false;
    const push = slowPush(undefined, { title: "Batch", settled: () => settled });
    push.release();
    try {
      push.emit("session.execution.succeeded", "root");
      await push.notifications.close();
      expect(push.deliveries).toEqual([]);
    } finally {
      await push.notifications.close();
    }
    const ready = slowPush(undefined, { title: "Batch", settled: () => settled });
    ready.release();
    ready.emit("permission.asked", "root");
    await ready.started;
    settled = true;
    ready.emit("session.execution.succeeded", "root");
    await waitFor(() => expect(ready.deliveries).toHaveLength(2));
    await ready.notifications.close();
    expect(ready.deliveries.map(({ title }) => title)).toEqual([
      "Permission requested: Batch",
      "Session completed: Batch",
    ]);
  });

  test("oversized routing data cannot exceed the notification budget", async () => {
    const push = slowPush();
    push.emit("permission.asked", "session".repeat(1_000));
    push.release();
    await push.notifications.close();
    expect(push.deliveries).toEqual([]);
  });

  test("slow delivery coalesces each session to its latest state and sends permissions and questions first", async () => {
    const push = slowPush();
    try {
      push.emit("session.execution.succeeded", "sending");
      await push.started;
      push.emit("session.execution.succeeded", "older");
      for (let i = 0; i < 500; i++) push.emit("session.execution.succeeded", "same");
      push.emit("session.execution.failed", "same");
      push.emit("session.execution.succeeded", "permission");
      push.emit("permission.asked", "permission");
      push.emit("session.execution.succeeded", "question");
      push.emit("form.created", "question");
      push.emit("permission.asked", "resolved");
      push.emit("session.execution.succeeded", "resolved");
      expect(push.reads).toEqual(["sending", "sending"]);
      push.release();
      await waitFor(() => expect(push.deliveries).toHaveLength(6), { timeout: 10_000 });
      await push.notifications.close();
      expect(push.deliveries.map(({ body, data }) => [data?.sessionID, body])).toEqual([
        ["sending", "Session completed."],
        ["permission", "Permission requested."],
        ["question", "Question asked."],
        ["same", "Encountered an error."],
        ["older", "Session completed."],
        ["resolved", "Session completed."],
      ]);
      expect(new Set(push.reads).size).toBe(6);
    } finally {
      push.release();
      await push.notifications.close();
    }
  });

  test("a newer attention state supersedes a completion still reading its session", async () => {
    const read = Promise.withResolvers<void>();
    const push = slowPush(read.promise);
    try {
      push.emit("session.execution.succeeded", "same");
      await push.reading;
      push.emit("permission.asked", "same");
      read.resolve();
      await push.started;
      push.release();
      await push.notifications.close();
      expect(push.deliveries).toEqual([
        {
          title: "Permission requested: Untitled session",
          body: "Permission requested.",
          data: { serverId: "queue-host", sessionID: "same" },
        },
      ]);
    } finally {
      read.resolve();
      push.release();
      await push.notifications.close();
    }
  });

  const question = { metadata: { kind: "question" } };
  const told = (push: ReturnType<typeof slowPush>) =>
    push.deliveries.map(({ body, data }) => [data?.sessionID, body]);

  test("subagent attention: a native child's failure and completion stay quiet while a root's failure does not", async () => {
    await using push = slowPush();
    push.release();
    push.emit("session.execution.failed", "child");
    push.emit("session.execution.succeeded", "child");
    push.emit("session.execution.failed", "root");
    await waitFor(() => expect(push.reads).toContain("root"));
    await waitFor(() => expect(push.deliveries).toHaveLength(1));
    await push.notifications.close();
    expect(told(push)).toEqual([["root", "Encountered an error."]]);
  });

  test("subagent attention: a form with no question kind on a child still pages the human, once, under its root's name", async () => {
    await using push = slowPush(undefined, { titles: { root: "Root task", child: "Child task" } });
    push.release();
    push.emit("form.created", "child", { metadata: { kind: "approval" } });
    push.emit("form.created", "root");
    await waitFor(() => expect(push.deliveries).toHaveLength(2));
    await push.notifications.close();
    // The child's form and the root's own read the same: the child's name never leaves.
    const root = {
      title: "Needs You: Root task",
      body: "Question asked.",
      data: { serverId: "queue-host", sessionID: "root" },
    };
    expect(push.deliveries).toEqual([root, root]);
  });

  test("subagent attention: a child's or grandchild's permission pages the human under its root's name; a root's is unchanged", async () => {
    await using push = slowPush(undefined, {
      titles: {
        root: "Root task",
        child: "Child task",
        grandchild: "Grandchild task",
        solo: "Solo",
      },
      parents: { grandchild: "child" },
    });
    push.release();
    push.emit("permission.asked", "child", { action: "shell" });
    await waitFor(() => expect(push.deliveries).toHaveLength(1));
    push.emit("permission.asked", "grandchild", { action: "shell" });
    await waitFor(() => expect(push.deliveries).toHaveLength(2));
    push.emit("permission.asked", "solo", { action: "shell" });
    await waitFor(() => expect(push.deliveries).toHaveLength(3));
    await push.notifications.close();
    expect(push.deliveries).toEqual([
      {
        title: "Permission requested: Root task",
        body: "Permission requested: shell",
        data: { serverId: "queue-host", sessionID: "root" },
      },
      {
        title: "Permission requested: Root task",
        body: "Permission requested: shell",
        data: { serverId: "queue-host", sessionID: "root" },
      },
      {
        title: "Permission requested: Solo",
        body: "Permission requested: shell",
        data: { serverId: "queue-host", sessionID: "solo" },
      },
    ]);
  });

  test("subagent attention: a child whose parent is missing is its own root for a permission", async () => {
    await using push = slowPush(undefined, { titles: { child: "Child task" }, missing: ["root"] });
    push.release();
    push.emit("permission.asked", "child", { action: "shell" });
    await waitFor(() => expect(push.deliveries).toHaveLength(1));
    await push.notifications.close();
    expect(push.deliveries).toEqual([
      {
        title: "Permission requested: Child task",
        body: "Permission requested: shell",
        data: { serverId: "queue-host", sessionID: "child" },
      },
    ]);
  });

  test("subagent attention: a viewer focused on the root silences its child's permission, and only while it is", async () => {
    await using push = slowPush();
    push.release();
    const viewer = {};
    push.notifications.heartbeat(viewer, {
      deviceType: "mobile",
      appVisible: true,
      focusedSessionID: "root",
      lastActivityAt: new Date().toISOString(),
    });
    push.emit("permission.asked", "child", { action: "shell" });
    await waitFor(() => expect(push.reads).toContain("root"));
    await Bun.sleep(100);
    expect(push.deliveries).toEqual([]);
    push.notifications.detach(viewer);
    push.emit("permission.asked", "child", { action: "shell" });
    await waitFor(() => expect(push.deliveries).toHaveLength(1));
  });

  // The plugin routes a native child's question to its parent agent, so native ancestry decides
  // without asking the plugin. A root with the retired background annotation is a root.
  test("subagent attention: a child's routed question stays quiet while a root's pages the human", async () => {
    await using push = slowPush(undefined, { legacyHelpers: ["legacy"] });
    push.release();
    push.emit("form.created", "child", question);
    push.emit("form.created", "root", question);
    push.emit("form.created", "legacy", question);
    await waitFor(() => expect(push.deliveries).toHaveLength(2));
    await push.notifications.close();
    expect(told(push).sort(([a], [b]) => byText(a, b))).toEqual([
      ["legacy", "Question asked."],
      ["root", "Question asked."],
    ]);
    expect(push.paths.filter((route) => route.startsWith("/api/rpc/"))).toEqual([]);
  });

  test.each([
    {
      title:
        "subagent attention: a routed question on a child does not displace its queued request for the human",
      order: ["permission", "question"],
    },
    {
      title:
        "subagent attention: a later permission still replaces an earlier routed question on the same child",
      order: ["question", "permission"],
    },
  ])("$title", async ({ order }) => {
    const push = slowPush();
    try {
      push.emit("session.execution.succeeded", "sending");
      await push.started;
      // The sender is busy, so both wait in the queue for the same session.
      for (const kind of order) {
        if (kind === "permission") push.emit("permission.asked", "child");
        else push.emit("form.created", "child", question);
      }
      push.release();
      await waitFor(() => expect(push.deliveries).toHaveLength(2));
      await push.notifications.close();
      expect(told(push)).toEqual([
        ["sending", "Session completed."],
        ["root", "Permission requested."],
      ]);
    } finally {
      push.release();
      await push.notifications.close();
    }
  });

  test("subagent attention: a routed question on a child does not swallow the request still being read", async () => {
    const read = Promise.withResolvers<void>();
    const push = slowPush(read.promise);
    push.release();
    try {
      push.emit("permission.asked", "child");
      await push.reading;
      // Parallel tool calls in one step: the question arrives while the permission is read.
      push.emit("form.created", "child", question);
      read.resolve();
      await waitFor(() => expect(push.deliveries).toHaveLength(1));
      await push.notifications.close();
      expect(told(push)).toEqual([["root", "Permission requested."]]);
    } finally {
      read.resolve();
      await push.notifications.close();
    }
  });

  test.each([
    ["session.execution.failed", "Encountered an error."],
    ["session.execution.succeeded", "Session completed."],
  ])(
    "subagent attention: a root with legacy background metadata still reports its %s",
    async (type, body) => {
      await using push = slowPush(undefined, { legacyHelpers: ["legacy"] });
      push.release();
      push.emit(type, "legacy");
      await waitFor(() => expect(push.deliveries).toHaveLength(1));
      await push.notifications.close();
      expect(told(push)).toEqual([["legacy", body]]);
    },
  );

  // Sessions in each half of the flood: the bound is 128 and a flood only has to pass it twice over.
  // Every event is one synchronous durable write (pending-completions.json), about 3 ms at load 36,
  // so a flood of 1,000 per half cost 6 s and ran past the 30 s timeout on a loaded gate.
  const FLOOD = 300;
  test.each([
    {
      backlog: "completions",
      type: "session.execution.succeeded",
      first: "permission",
      last: `session-${2 * FLOOD - 1}`,
    },
    {
      backlog: "permissions",
      type: "permission.asked",
      first: `session-${FLOOD - 126}`,
      last: "question",
    },
  ])(
    "slow delivery bounds pending work to 128 sessions under a flood of $backlog",
    async ({ type, first, last }) => {
      const push = slowPush();
      try {
        push.emit("session.execution.succeeded", "sending");
        await push.started;
        for (let i = 0; i < FLOOD; i++) push.emit(type, `session-${i}`);
        push.emit("permission.asked", "permission");
        push.emit("form.created", "question");
        for (let i = FLOOD; i < 2 * FLOOD; i++)
          push.emit("session.execution.succeeded", `session-${i}`);
        expect(push.reads).toEqual(["sending", "sending"]);
        push.release();
        await waitFor(() => expect(push.deliveries).toHaveLength(129), { timeout: 20_000 });
        await push.notifications.close();
        expect(push.deliveries).toHaveLength(129);
        expect(new Set(push.reads).size).toBe(129);
        expect(push.deliveries[1].data?.sessionID).toBe(first);
        expect(push.deliveries.at(-1)?.data?.sessionID).toBe(last);
        expect(push.deliveries).toContainEqual({
          title: "Permission requested: Untitled session",
          body: "Permission requested.",
          data: { serverId: "queue-host", sessionID: "permission" },
        });
        expect(push.deliveries).toContainEqual({
          title: "Needs You: Untitled session",
          body: "Question asked.",
          data: { serverId: "queue-host", sessionID: "question" },
        });
      } finally {
        push.release();
        await push.notifications.close();
      }
    },
  );

  test("an offline device keeps receiving notifications for 30 days after it last connected", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "hoorse-push-notifications-"));
    homes.push(home);
    const filePath = path.join(home, "push-tokens.json");
    let now = Date.parse("2026-08-10T00:00:00.000Z");
    const deliveries: string[][] = [];
    const pushNotifications = createPushNotifications({
      logger: createLogger({ level: "silent" }),
      filePath,
      now: () => now,
      deliver: async (tokens) => {
        deliveries.push(tokens);
      },
    });

    const day = 24 * 60 * 60 * 1000;
    pushNotifications.renew("ExponentPushToken[offline-device]");
    // Still connected ten days later: the 30 days start again from there.
    now += 10 * day;
    pushNotifications.renew("ExponentPushToken[offline-device]");
    now += 30 * day - 1;
    await pushNotifications.send({ title: "Agent finished", body: "Done" });
    expect(deliveries).toEqual([["ExponentPushToken[offline-device]"]]);

    deliveries.length = 0;
    now += 1;
    await pushNotifications.send({ title: "Agent finished", body: "Done" });

    expect(deliveries).toEqual([]);
    expect(JSON.parse(readFileSync(filePath, "utf8"))).toEqual({ subscriptions: [] });
  });

  test("online revocation stops notifications immediately", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "hoorse-push-notifications-"));
    homes.push(home);
    const deliveries: string[][] = [];
    const pushNotifications = createPushNotifications({
      logger: createLogger({ level: "silent" }),
      filePath: path.join(home, "push-tokens.json"),
      now: () => Date.parse("2026-08-10T00:00:00.000Z"),
      deliver: async (tokens) => {
        deliveries.push(tokens);
      },
    });

    pushNotifications.renew("ExponentPushToken[online-device]");
    pushNotifications.revoke("ExponentPushToken[online-device]");
    await pushNotifications.send({ title: "Agent finished", body: "Done" });

    expect(deliveries).toEqual([]);
  });
});

describe("notification catch-up", () => {
  interface FakeSession {
    id: string;
    parentID?: string;
    location: { directory: string };
    outcome?: "succeeded" | "failed" | "interrupted";
    time: {
      created: number;
      updated: number;
      busy?: number;
      idle?: number;
      viewed?: number;
      archived?: number;
    };
  }
  interface Pending {
    permissions: Record<string, unknown>[];
    forms: Record<string, unknown>[];
  }
  const WINDOW = 15 * 60 * 1_000;
  const KINDS: Record<string, string> = {
    "Session completed": "done",
    "Session failed": "failed",
    "Permission requested": "permission",
    "Needs You": "question",
  };
  const homes: string[] = [];
  const pushes: PushNotifications[] = [];
  afterEach(async () => {
    for (const push of pushes.splice(0)) await push.close();
    for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
  });
  const turnID = (session: FakeSession) => `${session.id}-${session.time.idle}`;
  const newHome = () => {
    const home = mkdtempSync(path.join(tmpdir(), "hoorse-push-catch-up-"));
    homes.push(home);
    return home;
  };
  /** A home an earlier daemon followed up to `catchUpFrom`. */
  const savedHome = (catchUpFrom: number) => {
    const home = newHome();
    writeFileSync(
      path.join(home, "observed-completions.json"),
      JSON.stringify({ catchUpFrom, turns: [], requests: [] }),
    );
    return home;
  };

  /**
   * A host whose sessions and pending requests the case sets; native and plugin reads answer from
   * them. The clock only moves when the case moves it.
   */
  function host(
    sessions: Map<string, FakeSession>,
    options: {
      clock: Clock;
      home?: string;
      pending?: Pending;
      failLists?: number;
      pendingGate?: Promise<void>;
      /** Holds this session's message reads, each answered from the state it was asked in. */
      messageGate?: { sessionID: string; gate: Promise<void> };
      /** Runs inside every idle-marker read, with the read's abort signal. */
      messageHook?: (sessionID: string, signal?: AbortSignal) => Promise<void> | void;
    },
  ) {
    const home = options.home ?? newHome();
    const pending = options.pending ?? { permissions: [], forms: [] };
    const delivered: string[] = [];
    let listener: ((event: OpenCodeNativeEvent) => void) | undefined;
    let lists = 0;
    let pendingReads = 0;
    const pendingPages: [id: string, directory: string][][] = [];
    let messageReads = 0;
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
      logger: createLogger({ level: "silent" }),
      filePath: path.join(home, "push-tokens.json"),
      now: () => options.clock.now(),
      opencode: {
        serverId: "catch-up-host",
        bridge: {
          observeEvents(callback) {
            listener = callback;
            return () => {
              listener = undefined;
            };
          },
          async call(_permissions, request, signal) {
            if (request.path === "/api/session") {
              if (++lists <= (options.failLists ?? 0))
                return respond(request.requestId, { error: "busy" }, 500);
              const data = [...sessions.values()].sort((a, b) => b.time.updated - a.time.updated);
              return respond(request.requestId, { data, cursor: {} });
            }
            if (request.path === "/api/session/active") {
              const running = [...sessions.values()].filter(
                ({ time }) => (time.busy ?? 0) > (time.idle ?? 0),
              );
              return respond(request.requestId, {
                data: Object.fromEntries(running.map(({ id }) => [id, { type: "running" }])),
              });
            }
            if (request.path.endsWith("/sessions.pending.list")) {
              pendingReads++;
              // As the plugin does, answer only for the sessions asked about, from the folder each
              // is listed in. A request stays in the folder it was asked in (`directory`).
              const asked = new Map(
                askedSessions(request.body).map(({ id, location }) => [id, location.directory]),
              );
              pendingPages.push([...asked]);
              await options.pendingGate;
              const answer = (rows: Record<string, unknown>[]) =>
                structuredClone(
                  rows
                    .filter(
                      (row) => asked.get(String(row.sessionID)) === (row.directory ?? "/fixture"),
                    )
                    .map(({ directory: _directory, ...row }) => row),
                );
              return respond(request.requestId, {
                output: { permissions: answer(pending.permissions), forms: answer(pending.forms) },
              });
            }
            if (request.path.endsWith("/sessions.settlement"))
              return respond(request.requestId, {
                output: { settlement: "subtree-v1", running: false, settled: true },
              });
            if (request.path === "/api/experimental/automation")
              return respond(request.requestId, { data: [] });
            const parts = request.path.split("/").map(decodeURIComponent);
            if (parts.at(-1) === "message") {
              const session = sessions.get(parts.at(-2)!)!;
              const response = respond(request.requestId, {
                data: [
                  {
                    id: `msg_${turnID(session)}`,
                    type: "idle",
                    outcome: session.outcome,
                    time: { created: session.time.idle },
                  },
                ],
                cursor: {},
              });
              if (options.messageGate?.sessionID === session.id) {
                messageReads++;
                await options.messageGate.gate;
              }
              await options.messageHook?.(session.id, signal);
              return response;
            }
            return respond(request.requestId, { data: sessions.get(parts.at(-1)!) });
          },
        },
      },
      deliver: async (_tokens, payload) => {
        delivered.push(`${KINDS[payload.title.split(":")[0]]} ${String(payload.data?.sessionID)}`);
      },
    });
    pushes.push(notifications);
    notifications.renew("ExponentPushToken[catch-up-device]");
    const state = (): { catchUpFrom: number } =>
      JSON.parse(readFileSync(path.join(home, "observed-completions.json"), "utf8"));
    const send = (event: OpenCodeNativeEvent) => listener?.(event);
    let barriers = 0;
    return {
      home,
      delivered,
      notifications,
      [Symbol.asyncDispose]: () => notifications.close(),
      pendingReads: () => pendingReads,
      pendingPages: () => pendingPages,
      lists: () => lists,
      messageReads: () => messageReads,
      /** A new stream connects now; returns that time. */
      connect: () => {
        const at = options.clock.now();
        options.clock.hold(at);
        send({ type: "server.connected", data: {} });
        options.clock.hold(undefined);
        return at;
      },
      /** The catch-up of a stream that connected at `at` finished. */
      caughtUp: (at: number) =>
        waitFor(() => expect(state().catchUpFrom).toBeGreaterThanOrEqual(at - 10_000), {
          timeout: 5_000,
        }),
      /**
       * Events sent so far were admitted, every completion was delivered or retired, then a live
       * failure queued behind every other push was sent: nothing admitted before it is on its way.
       */
      async quiet() {
        await Bun.sleep(10);
        const outbox = path.join(home, "pending-completions.json");
        await waitFor(
          () =>
            expect(existsSync(outbox) ? JSON.parse(readFileSync(outbox, "utf8")) : []).toEqual([]),
          { timeout: 5_000 },
        );
        const barrier = finished(`barrier-${++barriers}`, options.clock.now(), {
          outcome: "failed",
        });
        sessions.set(barrier.id, barrier);
        send(turn(barrier));
        await waitFor(() => expect(delivered).toContain(`failed ${barrier.id}`), {
          timeout: 5_000,
        });
        delivered.splice(delivered.indexOf(`failed ${barrier.id}`), 1);
        sessions.delete(barrier.id);
      },
      live: send,
      turn: (session: FakeSession) => send(turn(session)),
    };
  }
  function finished(
    id: string,
    idle: number,
    extra: Partial<Omit<FakeSession, "time">> & { time?: Partial<FakeSession["time"]> } = {},
  ): FakeSession {
    return {
      id,
      location: { directory: "/fixture" },
      outcome: "succeeded",
      ...extra,
      time: { created: idle - 10, busy: idle - 5, idle, updated: idle, ...extra.time },
    };
  }
  /** A session blocked on a request since `busy`. */
  function waiting(id: string, busy: number, parentID?: string): FakeSession {
    return {
      id,
      parentID,
      location: { directory: "/fixture" },
      time: { created: busy - 10, busy, updated: busy },
    };
  }
  function turn(session: FakeSession): OpenCodeNativeEvent {
    return {
      id: `evt_${turnID(session)}`,
      type: `session.execution.${session.outcome}`,
      data: { sessionID: session.id },
    };
  }
  const permission = (id: string, sessionID: string) => ({
    id,
    sessionID,
    action: "shell",
    resources: [],
  });
  const question = (id: string, sessionID: string) => ({
    id,
    sessionID,
    title: "Pick one",
    metadata: { kind: "question" },
    fields: [{ key: "answer", type: "string", title: "Which one?" }],
  });
  const sorted = (values: string[]) => [...values].sort();
  /** Real time, moved forward by the case, and held still while a stream connects. */
  function clockAt() {
    let offset = 0;
    let stopped: number | undefined;
    return {
      now: () => stopped ?? Date.now() + offset,
      advance: (ms: number) => {
        offset += ms;
      },
      hold: (at: number | undefined) => {
        stopped = at;
      },
    };
  }
  type Clock = ReturnType<typeof clockAt>;

  test("a new stream notifies what it missed once, under the live rules", async () => {
    const clock = clockAt();
    const sessions = new Map<string, FakeSession>();
    const pending: Pending = { permissions: [], forms: [] };
    const push = host(sessions, { clock, pending, home: savedHome(clock.now()) });
    clock.advance(60_000);
    const at = clock.now() - 1_000;
    for (const session of [
      finished("running", at + 9, { time: { busy: at + 9.5 } }),
      finished("interrupted", at + 8, { outcome: "interrupted" }),
      finished("failed", at + 8),
      finished("viewed", at + 7, { time: { viewed: at + 7 } }),
      finished("archived", at + 6, { time: { archived: at + 6 } }),
      finished("child", at + 5, { parentID: "root" }),
      finished("child-failed", at + 5, { parentID: "root", outcome: "failed" }),
      finished("root", at + 1),
      waiting("asker", at - 60 * 60 * 1_000),
      waiting("questioner", at - 60 * 60 * 1_000),
      waiting("subagent", at - 60 * 60 * 1_000, "root"),
    ])
      sessions.set(session.id, session);
    sessions.get("failed")!.outcome = "failed";
    pending.permissions.push(permission("per_asker", "asker"));
    pending.forms.push(
      question("frm_questioner", "questioner"),
      question("frm_subagent", "subagent"),
    );
    await push.caughtUp(push.connect());
    await push.quiet();
    // The subagent's question goes to its parent agent; the children stay quiet.
    expect(sorted(push.delivered)).toEqual(
      sorted(["done root", "failed failed", "permission asker", "question questioner"]),
    );

    // A reconnect reads again and repeats nothing.
    clock.advance(60_000);
    sessions.set("later", finished("later", clock.now() - 1_000));
    await push.caughtUp(push.connect());
    await push.quiet();
    expect(push.delivered.slice(4)).toEqual(["done later"]);

    // The same turns and requests arriving live afterwards are the same native items.
    push.turn(sessions.get("later")!);
    push.turn(sessions.get("failed")!);
    push.live({
      id: "evt_asked_live",
      type: "permission.asked",
      data: permission("per_asker", "asker"),
    });
    push.live({
      id: "evt_form_live",
      type: "form.created",
      data: { form: question("frm_questioner", "questioner") },
    });
    await push.quiet();
    expect(push.delivered).toHaveLength(5);
  });

  test("a restart catches up on what happened while stopped, never on what the last daemon saw", async () => {
    const clock = clockAt();
    const sessions = new Map<string, FakeSession>();
    const pending: Pending = { permissions: [], forms: [] };
    const first = host(sessions, { clock, pending });
    clock.advance(60_000);
    await first.caughtUp(first.connect());
    const seen = finished("seen", clock.now(), {
      time: { updated: clock.now() + 9 },
    });
    sessions.set("seen", seen);
    first.turn(seen);
    sessions.set("asker", waiting("asker", clock.now()));
    pending.permissions.push(permission("per_asker", "asker"));
    first.live({ id: "evt_asked", type: "permission.asked", data: pending.permissions[0] });
    await first.quiet();
    expect(sorted(first.delivered)).toEqual(sorted(["done seen", "permission asker"]));
    await first.notifications.close();

    clock.advance(60_000);
    sessions.set("stopped", finished("stopped", clock.now() - 30_000));
    sessions.set("questioner", waiting("questioner", clock.now() - 20_000));
    pending.forms.push(question("frm_questioner", "questioner"));
    const next = host(sessions, { clock, pending, home: first.home });
    clock.advance(1_000);
    await next.caughtUp(next.connect());
    await next.quiet();
    expect(sorted(next.delivered)).toEqual(sorted(["done stopped", "question questioner"]));
  });

  test("the window passes over a turn that ended 15 minutes before the reconnect, never a pending request", async () => {
    const clock = clockAt();
    // Held until the stream connects, so the window's edge is exact.
    clock.hold(clock.now());
    const home = savedHome(clock.now() - 60 * 60 * 1_000);
    const edge = clock.now() - WINDOW;
    const sessions = new Map<string, FakeSession>(
      [
        finished("inside", edge + 1),
        finished("edge", edge),
        finished("failed-inside", edge + 1, { outcome: "failed" }),
        finished("failed-outside", edge - 1, { outcome: "failed" }),
        waiting("asker", clock.now() - 50 * 60 * 1_000),
      ].map((session) => [session.id, session]),
    );
    const pending: Pending = { permissions: [permission("per_asker", "asker")], forms: [] };
    const push = host(sessions, { clock, pending, home });
    expect(push.connect()).toBe(edge + WINDOW);
    await push.caughtUp(edge + WINDOW);
    await push.quiet();
    expect(sorted(push.delivered)).toEqual(
      sorted(["done inside", "failed failed-inside", "permission asker"]),
    );
    // What the window passed over is never caught up later.
    clock.advance(60_000);
    await push.caughtUp(push.connect());
    await push.quiet();
    expect(push.delivered).toHaveLength(3);
  });

  test("a home without saved state starts at its own start and records what is already pending", async () => {
    const clock = clockAt();
    const sessions = new Map<string, FakeSession>([
      [
        "before",
        finished("before", clock.now() - 1_000, {
          time: { updated: clock.now() + 9_000 },
        }),
      ],
      ["asker", waiting("asker", clock.now() - 1_000)],
    ]);
    const pending: Pending = { permissions: [permission("per_asker", "asker")], forms: [] };
    const fresh = host(sessions, { clock, pending });
    clock.advance(60_000);
    sessions.set("after", finished("after", clock.now() - 1_000));
    await fresh.caughtUp(fresh.connect());
    await fresh.quiet();
    expect(fresh.delivered).toEqual(["done after"]);
    // Recorded, so a later stream does not notify it either; a new request does.
    clock.advance(60_000);
    sessions.set("questioner", waiting("questioner", clock.now() - 1_000));
    pending.forms.push(question("frm_questioner", "questioner"));
    await fresh.caughtUp(fresh.connect());
    await fresh.quiet();
    expect(fresh.delivered).toEqual(["done after", "question questioner"]);
  });

  test("a request answered while the catch-up reads does not notify", async () => {
    const clock = clockAt();
    const home = savedHome(clock.now() - 60_000);
    const sessions = new Map<string, FakeSession>([
      ["asker", waiting("asker", clock.now() - 30_000)],
      ["questioner", waiting("questioner", clock.now() - 30_000)],
    ]);
    const pending: Pending = {
      permissions: [permission("per_asker", "asker")],
      forms: [question("frm_questioner", "questioner")],
    };
    const gate = Promise.withResolvers<void>();
    const push = host(sessions, { clock, pending, home, pendingGate: gate.promise });
    const connected = push.connect();
    await waitFor(() => expect(push.pendingReads()).toBe(1), { timeout: 5_000 });
    // The read already holds both requests; their answers arrive before it lands.
    push.live({
      id: "evt_replied",
      type: "permission.replied",
      data: { sessionID: "asker", requestID: "per_asker", reply: "once" },
    });
    push.live({
      id: "evt_cancelled",
      type: "form.cancelled",
      data: { sessionID: "questioner", id: "frm_questioner" },
    });
    gate.resolve();
    await push.caughtUp(connected);
    await push.quiet();
    expect(push.delivered).toEqual([]);
  });

  test("a request on an idle session that nothing else updated is found", async () => {
    const clock = clockAt();
    const home = savedHome(clock.now() - 60_000);
    // Finished and seen two hours ago: neither running nor updated since the last stream.
    const hoursAgo = clock.now() - 2 * 60 * 60 * 1_000;
    const idle = (id: string) => finished(id, hoursAgo, { time: { viewed: hoursAgo } });
    const sessions = new Map<string, FakeSession>(
      ["idle-asker", "idle-questioner"].map((id) => [id, idle(id)]),
    );
    const pending: Pending = {
      permissions: [permission("per_idle", "idle-asker")],
      forms: [question("frm_idle", "idle-questioner")],
    };
    const push = host(sessions, { clock, pending, home });
    await push.caughtUp(push.connect());
    await push.quiet();
    expect(sorted(push.delivered)).toEqual(
      sorted(["permission idle-asker", "question idle-questioner"]),
    );
  });

  test("a request on a session that moved folders notifies once", async () => {
    const clock = clockAt();
    const home = savedHome(clock.now() - 60_000);
    const mover = waiting("mover", clock.now() - 30_000);
    const sessions = new Map<string, FakeSession>([["mover", mover]]);
    const pending: Pending = {
      permissions: [{ ...permission("per_mover", "mover"), directory: "/fixture" }],
      forms: [],
    };
    const first = host(sessions, { clock, pending, home });
    await first.caughtUp(first.connect());
    await first.quiet();
    expect(first.delivered).toEqual(["permission mover"]);
    // Listed in another folder, the session's read leaves the request out.
    mover.location = { directory: "/moved" };
    clock.advance(60_000);
    await first.caughtUp(first.connect());
    // Listed in its first folder again, the read finds it: the same request, still notified.
    mover.location = { directory: "/fixture" };
    clock.advance(60_000);
    await first.caughtUp(first.connect());
    await first.quiet();
    expect(first.delivered).toEqual(["permission mover"]);
    // And across a restart that moved it away and back again.
    mover.location = { directory: "/moved" };
    clock.advance(60_000);
    await first.caughtUp(first.connect());
    await first.notifications.close();
    mover.location = { directory: "/fixture" };
    const next = host(sessions, { clock, pending, home });
    clock.advance(60_000);
    await next.caughtUp(next.connect());
    await next.quiet();
    expect(next.delivered).toEqual([]);
  });

  test("the pending read sends one folder-ordered inventory to the plugin", async () => {
    const clock = clockAt();
    const home = savedHome(clock.now() - 60_000);
    const hoursAgo = clock.now() - 2 * 60 * 60 * 1_000;
    // 600 idle sessions in 40 folders of 15, interleaved in the order the session list returns.
    const sessions = new Map<string, FakeSession>();
    for (let index = 0; index < 600; index++) {
      const session = finished(`s${index}`, hoursAgo - index, {
        location: { directory: `/folder-${index % 40}` },
        time: { viewed: hoursAgo },
      });
      sessions.set(session.id, session);
    }
    const pending: Pending = {
      permissions: [{ ...permission("per_last", "s599"), directory: "/folder-39" }],
      forms: [],
    };
    const push = host(sessions, { clock, pending, home });
    await push.caughtUp(push.connect());
    await push.quiet();
    expect(push.delivered).toEqual(["permission s599"]);
    const calls = push.pendingPages();
    expect(calls).toHaveLength(1);
    const expected: [string, string][] = [];
    const groups = Map.groupBy(sessions.values(), ({ location }) => location.directory);
    for (const [directory, group] of groups) {
      for (const { id } of group) expected.push([id, directory]);
    }
    expect(calls[0]).toEqual(expected);
  });

  test("a failed catch-up read retries instead of moving past the gap", async () => {
    const clock = clockAt();
    const sessions = new Map<string, FakeSession>();
    const push = host(sessions, { clock, failLists: 1 });
    clock.advance(60_000);
    sessions.set("missed", finished("missed", clock.now() - 1_000));
    push.connect();
    await waitFor(() => expect(push.delivered).toEqual(["done missed"]), { timeout: 5_000 });
  });

  test("a retried catch-up never sends a turn that ended more than 15 minutes before it reads", async () => {
    const clock = clockAt();
    const home = savedHome(clock.now() - 60 * 60 * 1_000);
    const sessions = new Map<string, FakeSession>([
      ["aged", finished("aged", clock.now() - WINDOW + 30_000)],
      ["recent", finished("recent", clock.now() - 1_000)],
    ]);
    const push = host(sessions, { clock, home, failLists: 1 });
    const connected = push.connect();
    await waitFor(() => expect(push.lists()).toBe(1), { timeout: 5_000 });
    // The first read failed; its retry reads a minute later, when "aged" is past the window.
    clock.advance(60_000);
    await push.caughtUp(connected + 60_000);
    await push.quiet();
    expect(push.delivered).toEqual(["done recent"]);
  });

  test("catch-up reads ended turns four at a time", async () => {
    const clock = clockAt();
    const sessions = new Map<string, FakeSession>();
    const pending: Pending = { permissions: [], forms: [] };
    const home = savedHome(clock.now());
    clock.advance(60_000);
    const base = clock.now();
    const ids = Array.from({ length: 12 }, (_, n) => "done-" + String(n).padStart(2, "0"));
    for (const [n, id] of ids.entries()) {
      sessions.set(id, finished(id, base - 1_000 - n));
    }
    let inFlight = 0;
    let maxInFlight = 0;
    const push = host(sessions, {
      clock,
      pending,
      home,
      messageHook: async () => {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await Bun.sleep(15);
        inFlight--;
      },
    });
    const connected = push.connect();
    await push.caughtUp(connected);
    await waitFor(() => expect(push.delivered).toHaveLength(12), { timeout: 5_000 });
    expect(maxInFlight).toBe(4);
    expect(sorted(push.delivered)).toEqual(sorted(ids.map((id) => "done " + id)));
  });

  test("a failed catch-up read aborts the other reads in flight", async () => {
    const clock = clockAt();
    const sessions = new Map<string, FakeSession>();
    const pending: Pending = { permissions: [], forms: [] };
    const aborted: string[] = [];
    let maxInFlight = 0;
    let inFlight = 0;
    const home = savedHome(clock.now());
    clock.advance(60_000);
    const base = clock.now();
    sessions.set("boom", finished("boom", base - 1_000, { time: { updated: base + 10 } }));
    for (let n = 0; n < 6; n++) sessions.set("held-" + n, finished("held-" + n, base - 2_000 - n));
    await using push = host(sessions, {
      clock,
      pending,
      home,
      messageHook: async (sessionID, signal) => {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        if (sessionID === "boom") {
          await Bun.sleep(15);
          inFlight--;
          throw new Error("marker read failed");
        }
        await new Promise<void>((_resolve, reject) => {
          const abort = () => {
            inFlight--;
            aborted.push(sessionID);
            reject(signal?.reason ?? new Error("aborted"));
          };
          if (signal?.aborted) abort();
          else signal?.addEventListener("abort", abort, { once: true });
        });
      },
    });
    push.connect();
    await waitFor(() => expect(aborted.length).toBeGreaterThanOrEqual(3), { timeout: 1_000 });
    expect(maxInFlight).toBe(4);
    expect(aborted.length).toBeLessThanOrEqual(3);
  });

  test("a turn the catch-up read yields to the session's newer live turn", async () => {
    const clock = clockAt();
    const home = savedHome(clock.now() - 60_000);
    const older = finished("busy", clock.now() - 1_000);
    const sessions = new Map<string, FakeSession>([["busy", older]]);
    const gate = Promise.withResolvers<void>();
    const push = host(sessions, {
      clock,
      home,
      messageGate: { sessionID: "busy", gate: gate.promise },
    });
    const connected = push.connect();
    // The catch-up holds the older turn's idle marker; the session runs and finishes again.
    await waitFor(() => expect(push.messageReads()).toBe(1), { timeout: 5_000 });
    const newer = finished("busy", clock.now() + 5);
    sessions.set("busy", newer);
    push.live({
      id: "evt_busy_started",
      type: "session.execution.started",
      data: { sessionID: "busy" },
    });
    push.turn(newer);
    // The newer turn's own completion check reads the marker too.
    await waitFor(() => expect(push.messageReads()).toBe(2), { timeout: 5_000 });
    gate.resolve();
    await push.caughtUp(connected);
    await push.quiet();
    expect(push.delivered).toEqual(["done busy"]);
  });
});
function localNotification(session: { title?: string; messages?: unknown }) {
  const payload = buildSessionNotification({
    serverId: "queue-host",
    attention: { type: "session.execution.succeeded", sessionID: "root" },
    session,
    assistantText: sessionAssistantPreview(session.messages, "evt_test-0"),
  });
  if (!payload) throw new Error("Expected local notification payload");
  return payload;
}

describe("local notification previews", () => {
  test("local previews omit fenced code, reasoning, tool output, older turns and text beyond the grapheme budget", () => {
    const family = "👨‍👩‍👧‍👦";
    const payload = localNotification({
      title: "password=title-secret",
      messages: {
        data: [
          { id: "msg_newer", type: "assistant", content: [{ type: "text", text: "A newer turn" }] },
          { id: "msg_test-0", type: "idle" },
          {
            id: "msg_reply",
            type: "assistant",
            content: [
              { type: "reasoning", text: "private reasoning" },
              { type: "tool", text: "private tool output" },
              { type: "text", text: "```txt\nraw file contents\n```\n" + family.repeat(100) },
            ],
          },
          { id: "msg_previous", type: "idle" },
          { id: "msg_old", type: "assistant", content: [{ type: "text", text: "An older turn" }] },
        ],
      },
    });
    expect(payload).toEqual({
      title: "Session completed: password=[redacted]",
      body: family.repeat(40) + "…",
      data: { serverId: "queue-host", sessionID: "root" },
    });
    expect(
      Buffer.byteLength(
        JSON.stringify({
          aps: { alert: { title: payload.title, body: payload.body }, sound: "default" },
          ...payload.data,
        }),
      ),
    ).toBeLessThan(4_096);
    expect(
      Buffer.byteLength(
        JSON.stringify({
          notification: { title: payload.title, body: payload.body },
          data: { body: JSON.stringify(payload) },
        }),
      ),
    ).toBeLessThan(4_096);
  });

  test("normalizing control characters cannot expose a credential", () => {
    const payload = localNotification({
      title: "pass\u0000word=title-secret",
      messages: {
        data: [
          { id: "msg_test-0", type: "idle" },
          {
            id: "msg_reply",
            type: "assistant",
            content: [{ type: "text", text: "pass\u0000word=reply-secret" }],
          },
        ],
      },
    });
    expect(payload).toEqual({
      title: "Session completed: password=[redacted]",
      body: "password=[redacted]",
      data: { serverId: "queue-host", sessionID: "root" },
    });
  });

  test.each([
    {
      name: "missing execution marker",
      messages: [
        { id: "msg_old", type: "assistant", content: [{ type: "text", text: "Earlier reply" }] },
      ],
    },
    {
      name: "previous execution",
      messages: [
        { id: "msg_test-0", type: "idle" },
        { id: "msg_previous", type: "idle" },
        { id: "msg_old", type: "assistant", content: [{ type: "text", text: "Earlier reply" }] },
      ],
    },
    {
      name: "previous prompt without an idle marker",
      messages: [
        { id: "msg_test-0", type: "idle" },
        { id: "msg_prompt", type: "user", text: "Private prompt" },
        { id: "msg_old", type: "assistant", content: [{ type: "text", text: "Earlier reply" }] },
      ],
    },
  ])("a $name cannot supply a stale completion preview", ({ messages }) => {
    expect(localNotification({ messages: { data: messages } }).body).toBe("Session completed.");
  });
});

describe("a device's Board alerts choice", () => {
  const homes: string[] = [];
  afterEach(() => {
    for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
  });

  function session(principalId?: string) {
    const home = mkdtempSync(path.join(tmpdir(), "hoorse-push-board-session-"));
    homes.push(home);
    const renewals: [string, string | undefined, boolean | undefined][] = [];
    const heartbeats: unknown[] = [];
    const pushNotifications: PushNotifications = {
      renew: (token, principal, boardAlerts) => void renewals.push([token, principal, boardAlerts]),
      revoke() {},
      async send() {},
      async close() {},
      heartbeat: (_source, heartbeat) => void heartbeats.push(heartbeat),
      detach() {},
    };
    const instance = new Session({
      clientId: "board-alerts",
      hoorseHome: home,
      logger: createLogger({ level: "silent" }),
      downloadTokenStore: new DownloadTokenStore({ ttlMs: 60_000 }),
      daemonConfigStore: new DaemonConfigStore(home, {}),
      pushNotifications,
      ...(principalId ? { principalId } : {}),
      onMessage() {},
      async onMessageToSource() {},
    });
    const source = {};
    instance.attachClientSource(source);
    return { instance, source, renewals, heartbeats };
  }

  test("register_push_token stores what the device asked for; a missing answer is a no", async () => {
    const { instance, source, renewals } = session();
    try {
      for (const boardAlerts of [true, false, undefined])
        await instance.handleMessage(
          { type: "register_push_token", token: "ExponentPushToken[phone]", boardAlerts },
          source,
        );
      expect(renewals).toEqual([
        ["ExponentPushToken[phone]", undefined, true],
        ["ExponentPushToken[phone]", undefined, false],
        ["ExponentPushToken[phone]", undefined, false],
      ]);
    } finally {
      await instance.cleanup();
    }
  });

  test("a heartbeat renews the token without answering for the device, and carries boardNotifications to the presence", async () => {
    const { instance, source, renewals, heartbeats } = session();
    try {
      await instance.handleMessage(
        { type: "register_push_token", token: "ExponentPushToken[phone]", boardAlerts: true },
        source,
      );
      await instance.handleMessage(
        {
          type: "client_heartbeat",
          deviceType: "web",
          appVisible: true,
          lastActivityAt: new Date().toISOString(),
          completionNotifications: true,
          boardNotifications: true,
        },
        source,
      );
      expect(renewals.at(-1)).toEqual(["ExponentPushToken[phone]", undefined, undefined]);
      expect(heartbeats).toEqual([expect.objectContaining({ boardNotifications: true })]);
    } finally {
      await instance.cleanup();
    }
  });
});
