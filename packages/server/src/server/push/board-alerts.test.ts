// The daemon's Board alerts: a fake plugin read, a fake clock and fake senders. Nothing here reaches Expo or a plugin.
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import { BoardNotificationMessageSchema } from "@hoorse/protocol/messages";
import { createLogger } from "../logger.js";
import { PRIVATE_FILE_MODE } from "../private-files.js";
import { waitFor } from "../../../../../test-utils/bun.js";
import { removeAfter } from "../../../../../test-utils/remove-after.js";
import { BoardAlerts, readBoardMine, type BoardAlertsOptions } from "./board-alerts.js";
import { createPushNotifications, type PushAudience } from "./index.js";
import type { Presence } from "./opencode-push.js";
import type { PushPayload } from "./push-service.js";

const POLL_MS = 300_000;
const START = Date.parse("2026-12-18T12:00:00.000Z");

interface Entry {
  group?: string;
  reason: string;
  item: { ref: string; number: number; repo: string; title: string; kind: string };
}
function entry(number: number, reason: string, over: Partial<Entry> = {}): Entry {
  return {
    group: "needs",
    reason,
    item: {
      ref: `northwind/harbor#${number}`,
      number,
      repo: "northwind/harbor",
      title: `Fix the aurora loader ${number}`,
      kind: "pr",
    },
    ...over,
  };
}
function mine(entries: Entry[], over: Record<string, unknown> = {}) {
  return { gh: "ok", login: "mira", fetched: START, stale: false, entries, repos: 1, ...over };
}

const roots: Disposable[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) root[Symbol.dispose]();
});

function rig(options: { phones?: boolean; file?: string; initial?: unknown } = {}) {
  const home = mkdtempSync(path.join(tmpdir(), "hoorse-board-alerts-"));
  roots.push(removeAfter(home));
  const file = options.file ?? path.join(home, "board-alerts.json");
  let clock = START;
  let answer: () => unknown = () => options.initial ?? mine([]);
  const reads: { since: number }[] = [];
  const phone: PushPayload[] = [];
  const timers: { ms: number; run: () => void; done: boolean }[] = [];
  const presences = new Map<object, Presence>();
  const forgotten: object[] = [];
  let phones = options.phones ?? true;
  const make = (): BoardAlerts =>
    new BoardAlerts({
      logger: createLogger({ level: "silent" }),
      serverId: "srv_board",
      file,
      now: () => clock,
      read: async (input) => {
        reads.push(input);
        return answer();
      },
      presences: () => [...presences],
      hasPhones: () => phones,
      sendPhones: async (payload) => {
        phone.push(payload);
        return true;
      },
      forget: (source) => void forgotten.push(source),
      after: (ms, run) => {
        const timer = {
          ms,
          done: false,
          run: () => {
            timer.done = true;
            run();
          },
        };
        timers.push(timer);
        return () => {
          timer.done = true;
        };
      },
    } satisfies BoardAlertsOptions);
  const alerts = make();
  roots.push({ [Symbol.dispose]: () => void alerts.close() });
  return {
    alerts,
    make,
    file,
    reads,
    phone,
    timers,
    presences,
    forgotten,
    answer(next: () => unknown) {
      answer = next;
    },
    phonesOn(on: boolean) {
      phones = on;
    },
    advance(ms: number) {
      clock += ms;
    },
    now: () => clock,
    pending: () => timers.filter((timer) => !timer.done),
    saved: () =>
      JSON.parse(readFileSync(file, "utf8")) as { v: number; login: string; keys: string[] },
  };
}

function desktop(
  now: number,
  over: {
    send?: Presence["send"];
    active?: boolean;
    board?: boolean;
    completions?: boolean;
    type?: "web" | "mobile";
  } = {},
): { presence: Presence; sent: unknown[] } {
  const sent: unknown[] = [];
  const lastActivityAt = over.active === false ? now - 10 * 60_000 : now;
  return {
    sent,
    presence: {
      heartbeat: {
        deviceType: over.type ?? "web",
        lastActivityAt: new Date(lastActivityAt).toISOString(),
        appVisible: true,
        completionNotifications: over.completions ?? true,
        boardNotifications: over.board ?? true,
      },
      receivedAt: now,
      lastActivityAt,
      send:
        over.send ??
        (async (message) => {
          sent.push(message);
          return true;
        }),
    },
  };
}

describe("Board alerts", () => {
  test("the first read only records what needs you", async () => {
    const t = rig();
    t.answer(() => mine([entry(702, "checks-failing"), entry(703, "review-requested")]));
    await t.alerts.poll();
    expect(t.phone).toEqual([]);
    expect(t.saved()).toEqual({
      v: 1,
      login: "mira",
      keys: ["northwind/harbor#702|checks-failing", "northwind/harbor#703|review-requested"],
    });
    expect(statSync(t.file).mode & 0o777).toBe(PRIVATE_FILE_MODE);
  });

  test("a pull request newly failing alerts once, and a repeat of the same reading stays quiet", async () => {
    const t = rig();
    await t.alerts.poll();
    t.answer(() => mine([entry(702, "checks-failing")]));
    await t.alerts.poll();
    expect(t.phone).toEqual([
      {
        title: "Checks failed on your pull request",
        body: "#702 Fix the aurora loader 702 · harbor",
        data: { serverId: "srv_board", board: "northwind/harbor#702" },
      },
    ]);
    await t.alerts.poll();
    await t.alerts.poll();
    expect(t.phone).toHaveLength(1);
  });

  test("each of the three reasons alerts with its own title; nothing else does", async () => {
    const t = rig();
    await t.alerts.poll();
    t.answer(() =>
      mine([
        entry(1, "checks-failing"),
        entry(2, "changes-requested"),
        entry(3, "review-requested"),
        entry(4, "assigned"),
        entry(5, "ready"),
        entry(6, "unresolved"),
        entry(7, "checks-failing", { group: "waiting" }),
        entry(8, "merged", { group: "shipped" }),
      ]),
    );
    await t.alerts.poll();
    expect(t.phone.map((payload) => payload.title)).toEqual([
      "Checks failed on your pull request",
      "Changes requested on your pull request",
      "Review requested from you",
    ]);
  });

  test("a key that leaves is forgotten, so the same reason alerts again when it returns", async () => {
    const t = rig();
    await t.alerts.poll();
    t.answer(() => mine([entry(702, "checks-failing")]));
    await t.alerts.poll();
    t.answer(() => mine([]));
    await t.alerts.poll();
    expect(t.saved().keys).toEqual([]);
    t.answer(() => mine([entry(702, "checks-failing")]));
    await t.alerts.poll();
    expect(t.phone).toHaveLength(2);
  });

  test("a pull request moving to another reason alerts for the new one", async () => {
    const t = rig();
    t.answer(() => mine([entry(702, "checks-failing")]));
    await t.alerts.poll();
    t.answer(() => mine([entry(702, "changes-requested")]));
    await t.alerts.poll();
    expect(t.phone.map((payload) => payload.title)).toEqual([
      "Changes requested on your pull request",
    ]);
    expect(t.saved().keys).toEqual(["northwind/harbor#702|changes-requested"]);
  });

  test("a different gh account records the new account's list without alerting", async () => {
    const t = rig();
    t.answer(() => mine([entry(702, "checks-failing")]));
    await t.alerts.poll();
    t.answer(() =>
      mine([entry(702, "checks-failing"), entry(9, "review-requested")], { login: "sam" }),
    );
    await t.alerts.poll();
    expect(t.phone).toEqual([]);
    expect(t.saved()).toEqual({
      v: 1,
      login: "sam",
      keys: ["northwind/harbor#702|checks-failing", "northwind/harbor#9|review-requested"],
    });
    t.answer(() =>
      mine(
        [entry(702, "checks-failing"), entry(9, "review-requested"), entry(10, "review-requested")],
        { login: "sam" },
      ),
    );
    await t.alerts.poll();
    expect(t.phone).toHaveLength(1);
  });

  test("at most three alerts go out per read; the rest are recorded and never sent", async () => {
    const t = rig();
    await t.alerts.poll();
    const five = [1, 2, 3, 4, 5].map((number) => entry(number, "review-requested"));
    t.answer(() => mine(five));
    await t.alerts.poll();
    expect(t.phone.map((payload) => payload.data?.board)).toEqual([
      "northwind/harbor#1",
      "northwind/harbor#2",
      "northwind/harbor#3",
    ]);
    expect(t.saved().keys).toHaveLength(5);
    await t.alerts.poll();
    expect(t.phone).toHaveLength(3);
  });

  test("a restart keeps what it already alerted and alerts what arrived while it was down", async () => {
    const first = rig();
    first.answer(() => mine([entry(702, "checks-failing")]));
    await first.alerts.poll();
    const second = rig({ file: first.file });
    second.answer(() => mine([entry(702, "checks-failing"), entry(703, "checks-failing")]));
    await second.alerts.poll();
    expect(second.phone.map((payload) => payload.data?.board)).toEqual(["northwind/harbor#703"]);
  });

  test("a reading with errors or a stale one alerts what is new but forgets nothing", async () => {
    const t = rig();
    t.answer(() => mine([entry(702, "checks-failing")]));
    await t.alerts.poll();
    t.answer(() => mine([], { error: "GitHub answered with errors for part of it" }));
    await t.alerts.poll();
    t.answer(() => mine([], { stale: true }));
    await t.alerts.poll();
    expect(t.saved().keys).toEqual(["northwind/harbor#702|checks-failing"]);
    t.answer(() => mine([entry(702, "checks-failing")]));
    await t.alerts.poll();
    expect(t.phone).toEqual([]);
  });

  test("an unusable file or a bad answer records nothing and alerts nothing", async () => {
    const t = rig();
    writeFileSync(t.file, "{ not json");
    t.answer(() => mine([entry(702, "checks-failing")]));
    const fresh = t.make();
    await fresh.poll();
    expect(t.phone).toEqual([]);
    expect(JSON.parse(readFileSync(t.file, "utf8")).keys).toEqual([
      "northwind/harbor#702|checks-failing",
    ]);
    t.answer(() => ({ nonsense: true }));
    await fresh.poll();
    expect(t.phone).toEqual([]);
    await fresh.close();
  });

  test("the state file keeps at most 500 keys, the newest", async () => {
    const t = rig();
    const many = (from: number, to: number) =>
      Array.from({ length: to - from }, (_, index) => entry(from + index, "review-requested"));
    t.answer(() => mine(many(0, 520)));
    await t.alerts.poll();
    const keys = t.saved().keys;
    expect(keys).toHaveLength(500);
    expect(keys.at(-1)).toBe("northwind/harbor#519|review-requested");
    expect(keys[0]).toBe("northwind/harbor#20|review-requested");
  });

  test("with nobody opted in there is no read and no timer", async () => {
    const t = rig({ phones: false });
    await t.alerts.poll();
    t.alerts.wake();
    expect(t.reads).toEqual([]);
    expect(t.pending()).toEqual([]);
    expect(existsSync(t.file)).toBe(false);
  });

  test("a desktop counts as opted in only with its OS sender, board and completion notifications, and a fresh heartbeat", async () => {
    const t = rig({ phones: false });
    const cases = [
      desktop(t.now(), { board: false }),
      desktop(t.now(), { completions: false }),
      desktop(t.now(), { type: "mobile" }),
      { presence: { ...desktop(t.now()).presence, send: undefined }, sent: [] },
      { presence: { ...desktop(t.now()).presence, receivedAt: t.now() - 4 * 60_000 }, sent: [] },
    ];
    for (const { presence } of cases) t.presences.set({}, presence);
    await t.alerts.poll();
    expect(t.reads).toEqual([]);
    t.presences.set({}, desktop(t.now()).presence);
    await t.alerts.poll();
    expect(t.reads).toHaveLength(1);
  });

  test("it reads My work since the host's local midnight", async () => {
    const t = rig();
    await t.alerts.poll();
    const since = t.reads[0]!.since;
    const midnight = new Date(t.now());
    midnight.setHours(0, 0, 0, 0);
    expect(since).toBe(midnight.getTime());
  });

  test("gh not ready: nothing is compared, recorded or sent", async () => {
    const t = rig();
    t.answer(() => mine([entry(702, "checks-failing")]));
    await t.alerts.poll();
    for (const gh of ["missing", "signed-out"]) {
      t.answer(() => mine([], { gh, login: null }));
      await t.alerts.poll();
    }
    expect(t.saved().keys).toEqual(["northwind/harbor#702|checks-failing"]);
    t.answer(() => mine([entry(702, "checks-failing"), entry(703, "checks-failing")]));
    await t.alerts.poll();
    expect(t.phone.map((payload) => payload.data?.board)).toEqual(["northwind/harbor#703"]);
  });

  test("a plugin that does not know board.mine stops the reads until the daemon restarts", async () => {
    const t = rig();
    t.answer(() => {
      throw Object.assign(new Error("Unknown RPC method: opencode-improved.board.mine"), {
        type: "rpc.method_not_found",
      });
    });
    await t.alerts.poll();
    expect(t.reads).toHaveLength(1);
    t.alerts.wake();
    await t.alerts.poll();
    expect(t.reads).toHaveLength(1);
    expect(t.pending()).toEqual([]);
    const restarted = t.make();
    t.answer(() => mine([]));
    await restarted.poll();
    expect(t.reads).toHaveLength(2);
    await restarted.close();
  });

  test("another failure keeps the loop going", async () => {
    const t = rig();
    t.answer(() => {
      throw new Error("timed out");
    });
    t.alerts.wake();
    t.pending()[0]!.run();
    await t.alerts.settled();
    expect(t.reads).toHaveLength(1);
    expect(t.pending().map((timer) => timer.ms)).toEqual([POLL_MS]);
  });
});

describe("Board alerts delivery follows the completion presence rules", () => {
  async function alert(t: ReturnType<typeof rig>) {
    await t.alerts.poll();
    t.answer(() => mine([entry(702, "checks-failing")]));
    await t.alerts.poll();
  }

  test("a recently active desktop gets it and the phone stays quiet", async () => {
    const t = rig();
    const mac = desktop(t.now());
    t.presences.set({}, mac.presence);
    await alert(t);
    expect(mac.sent).toHaveLength(1);
    expect(t.phone).toEqual([]);
    const message = mac.sent[0] as { payload: { id: string; notification: unknown } };
    expect(BoardNotificationMessageSchema.assert(message)).toMatchObject({
      type: "notifications.board",
      payload: {
        notification: {
          title: "Checks failed on your pull request",
          body: "#702 Fix the aurora loader 702 · harbor",
          data: { serverId: "srv_board", board: "northwind/harbor#702" },
        },
      },
    });
    expect(message.payload.id).toContain("northwind/harbor#702|checks-failing|");
  });

  test("an idle desktop gets it alongside the phone", async () => {
    const t = rig();
    const mac = desktop(t.now(), { active: false });
    t.presences.set({}, mac.presence);
    await alert(t);
    expect(mac.sent).toHaveLength(1);
    expect(t.phone).toHaveLength(1);
  });

  test("a desktop whose sender refuses is forgotten and the phone hears it", async () => {
    const t = rig();
    const source = {};
    const refusing = desktop(t.now(), { send: async () => false });
    t.presences.set(source, refusing.presence);
    await alert(t);
    expect(t.forgotten).toEqual([source]);
    expect(t.phone).toHaveLength(1);
  });

  test("a desktop that throws is treated as refusing", async () => {
    const t = rig();
    const source = {};
    t.presences.set(
      source,
      desktop(t.now(), {
        send: async () => {
          throw new Error("socket closed");
        },
      }).presence,
    );
    await alert(t);
    expect(t.forgotten).toEqual([source]);
    expect(t.phone).toHaveLength(1);
  });

  test("of two desktops the one in use gets it", async () => {
    const t = rig();
    const idle = desktop(t.now(), { active: false });
    const busy = desktop(t.now());
    t.presences.set({}, idle.presence);
    t.presences.set({}, busy.presence);
    await alert(t);
    expect(busy.sent).toHaveLength(1);
    expect(idle.sent).toEqual([]);
  });

  test("a desktop that did not opt in to the Board never suppresses the phone", async () => {
    const t = rig();
    const quiet = desktop(t.now(), { board: false });
    t.presences.set({}, quiet.presence);
    await alert(t);
    expect(quiet.sent).toEqual([]);
    expect(t.phone).toHaveLength(1);
  });

  test("the pull request's title is redacted before it leaves", async () => {
    const t = rig();
    const mac = desktop(t.now(), { active: false });
    t.presences.set({}, mac.presence);
    await t.alerts.poll();
    const secret = "ghp_" + "a".repeat(36);
    const risky = entry(702, "checks-failing");
    risky.item.title = `Rotate password=hunter2 ${secret}`;
    t.answer(() => mine([risky]));
    await t.alerts.poll();
    const sent = JSON.stringify([t.phone, mac.sent]);
    expect(sent).not.toContain("hunter2");
    expect(sent).not.toContain(secret);
    expect(t.phone).toHaveLength(1);
  });
});

describe("the Board alerts loop", () => {
  test("a wake starts the first read at once, and the next timer is set only after that read ends", async () => {
    const t = rig();
    t.alerts.wake();
    t.alerts.wake();
    expect(t.pending().map((timer) => timer.ms)).toEqual([0]);
    const release = Promise.withResolvers<void>();
    const held = release.promise.then(() => mine([]));
    t.answer(() => held);
    t.pending()[0]!.run();
    await waitFor(() => expect(t.reads).toHaveLength(1));
    // The read is still running: no second timer, and a wake adds none.
    expect(t.pending()).toEqual([]);
    t.alerts.wake();
    expect(t.pending()).toEqual([]);
    release.resolve();
    await t.alerts.settled();
    expect(t.pending().map((timer) => timer.ms)).toEqual([POLL_MS]);
  });

  test("it keeps polling while someone is opted in, and goes quiet when nobody is", async () => {
    const t = rig();
    t.alerts.wake();
    t.pending()[0]!.run();
    await t.alerts.settled();
    t.advance(POLL_MS);
    t.pending()[0]!.run();
    await t.alerts.settled();
    expect(t.reads).toHaveLength(2);
    t.phonesOn(false);
    t.advance(POLL_MS);
    t.pending()[0]!.run();
    await t.alerts.settled();
    expect(t.reads).toHaveLength(2);
    expect(t.pending()).toEqual([]);
  });

  test("a device coming back soon after a read waits out the rest of the interval", async () => {
    const t = rig();
    await t.alerts.poll();
    // The last device left: the next tick finds nobody and the loop stops.
    t.phonesOn(false);
    t.advance(10_000);
    t.pending()[0]!.run();
    await t.alerts.settled();
    expect(t.pending()).toEqual([]);
    t.phonesOn(true);
    t.advance(50_000);
    t.alerts.wake();
    expect(t.pending().map((timer) => timer.ms)).toEqual([POLL_MS - 60_000]);
    expect(t.reads).toHaveLength(1);
  });

  test("closing cancels the timer and later wakes do nothing", async () => {
    const t = rig();
    t.alerts.wake();
    await t.alerts.close();
    expect(t.pending()).toEqual([]);
    t.alerts.wake();
    expect(t.pending()).toEqual([]);
  });
});

describe("the board.mine read", () => {
  function bridge(status: number, data: unknown) {
    const calls: { path: string; body: unknown }[] = [];
    return {
      calls,
      call: async (
        _permissions: unknown,
        request: { requestId: string; path: string; body?: unknown },
      ) => {
        calls.push({ path: request.path, body: request.body });
        return {
          type: "opencode.call.response" as const,
          payload: {
            requestId: request.requestId,
            status,
            headers: {},
            error: null,
            body: { encoding: "json" as const, data },
          },
        };
      },
    };
  }

  test("calls the plugin's board.mine with the host's midnight and returns its output", async () => {
    const fake = bridge(200, { output: { gh: "ok", entries: [] } });
    const read = readBoardMine(fake as never);
    expect(await read({ since: 5 }, new AbortController().signal)).toEqual({
      gh: "ok",
      entries: [],
    });
    expect(fake.calls).toEqual([
      { path: "/api/rpc/opencode-improved/board.mine", body: { input: { since: 5 } } },
    ]);
  });

  test("an older plugin's refusal reaches the loop as the unknown-method error it stops on", async () => {
    const fake = bridge(400, {
      type: "rpc.method_not_found",
      message: "Unknown RPC method: opencode-improved.board.mine",
    });
    const home = mkdtempSync(path.join(tmpdir(), "hoorse-board-alerts-"));
    using _removal = removeAfter(home);
    let reads = 0;
    const read = readBoardMine(fake as never);
    const alerts = new BoardAlerts({
      logger: createLogger({ level: "silent" }),
      serverId: "srv_board",
      file: path.join(home, "board-alerts.json"),
      now: () => START,
      read: async (input, signal) => {
        reads++;
        return read(input, signal);
      },
      presences: () => [],
      hasPhones: () => true,
      sendPhones: async () => true,
      forget() {},
      after: () => () => {},
    });
    await alerts.poll();
    await alerts.poll();
    expect(reads).toBe(1);
    await alerts.close();
  });
});

describe("Board alerts in the push service", () => {
  const homes: Disposable[] = [];
  const closers: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const close of closers.splice(0)) await close();
    for (const home of homes.splice(0)) home[Symbol.dispose]();
  });

  /** A push service over a fake plugin: My work has one failing pull request, and the baseline is already recorded. */
  function service(options: { audience?: PushAudience; home?: string; bridge?: boolean } = {}) {
    const home = options.home ?? mkdtempSync(path.join(tmpdir(), "hoorse-board-alerts-service-"));
    if (!options.home) {
      homes.push(removeAfter(home));
      writeFileSync(
        path.join(home, "board-alerts.json"),
        JSON.stringify({ v: 1, login: "mira", keys: [] }),
      );
    }
    const calls: string[] = [];
    const deliveries: { tokens: string[]; payload: PushPayload }[] = [];
    const bridge = {
      observeEvents: () => () => {},
      call: async (_permissions: unknown, request: { requestId: string; path: string }) => {
        calls.push(request.path);
        return {
          type: "opencode.call.response" as const,
          payload: {
            requestId: request.requestId,
            status: 200,
            headers: {},
            error: null,
            body: {
              encoding: "json" as const,
              data: { output: mine([entry(702, "checks-failing")]) },
            },
          },
        };
      },
    };
    const push = createPushNotifications({
      logger: createLogger({ level: "silent" }),
      filePath: path.join(home, "push-tokens.json"),
      ...(options.bridge === false
        ? {}
        : { opencode: { bridge: bridge as never, serverId: "srv_board" } }),
      ...(options.audience ? { audience: options.audience } : {}),
      deliver: async (tokens, payload) => {
        deliveries.push({ tokens, payload });
      },
    });
    closers.push(() => push.close());
    return { push, home, calls, deliveries };
  }

  test("a token that asked gets the alert and one that did not gets nothing", async () => {
    const { push, calls, deliveries } = service();
    push.renew("ExponentPushToken[plain]");
    push.renew("ExponentPushToken[board]", undefined, true);
    await waitFor(() => expect(deliveries).toHaveLength(1));
    expect(deliveries[0]!.tokens).toEqual(["ExponentPushToken[board]"]);
    expect(deliveries[0]!.payload.data).toEqual({
      serverId: "srv_board",
      board: "northwind/harbor#702",
    });
    expect(calls).toEqual(["/api/rpc/opencode-improved/board.mine"]);
  });

  test("with no token that asked there is no read at all", async () => {
    const { push, calls, deliveries } = service();
    push.renew("ExponentPushToken[plain]");
    push.renew("ExponentPushToken[off]", undefined, false);
    await Bun.sleep(150);
    expect(calls).toEqual([]);
    expect(deliveries).toEqual([]);
  });

  test("a daemon with an audience serves several people and has no Board alerts", async () => {
    const { push, calls, deliveries } = service({ audience: async () => () => true });
    push.renew("ExponentPushToken[board]", "sam", true);
    await Bun.sleep(150);
    expect(calls).toEqual([]);
    expect(deliveries).toEqual([]);
  });

  test("a token that asked before a restart is read for as soon as the daemon starts", async () => {
    const first = service({ bridge: false });
    first.push.renew("ExponentPushToken[board]", undefined, true);
    await first.push.close();
    writeFileSync(
      path.join(first.home, "board-alerts.json"),
      JSON.stringify({ v: 1, login: "mira", keys: [] }),
    );
    const second = service({ home: first.home });
    await waitFor(() => expect(second.deliveries).toHaveLength(1));
    expect(second.deliveries[0]!.tokens).toEqual(["ExponentPushToken[board]"]);
  });
});
