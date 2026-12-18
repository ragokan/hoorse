import "@hoorse/protocol/arktype.config";
import { type } from "arktype";
import { BOARD } from "@hoorse/protocol/board";
import type { BoardNotificationMessage } from "@hoorse/protocol/messages";
import {
  buildBoardAlertNotification,
  isBoardAlertReason,
  type BoardAlertReason,
} from "@hoorse/protocol/session-notification";
import type { OpenCodeBridge } from "../../opencode/index.js";
import { bridgeClient } from "../../opencode/sdk-fetch.js";
import type { Logger } from "../logger.js";
import { writePrivateFileAtomicSync } from "../private-files.js";
import { loadPrivateJsonFile } from "./completion-store.js";
import { PRESENCE_MS, type Presence } from "./opencode-push.js";
import type { PushPayload } from "./push-service.js";
import { getErrorMessage } from "@hoorse/protocol/error-utils";

// What the state file keeps, and what one read may send: the rest of a burst is recorded, not sent.
const MAX_KEYS = 500;
const MAX_ALERTS_PER_READ = 3;

const State = type({
  v: "1",
  login: "string",
  keys: type("string").array().atMostLength(MAX_KEYS),
});
type State = typeof State.infer;

const Entry = type({
  "+": "ignore",
  group: "string",
  reason: "string",
  item: { "+": "ignore", ref: "string > 0", number: "number", repo: "string", title: "string" },
});
const Mine = type({
  "+": "ignore",
  gh: "string",
  login: "string | null",
  "stale?": "boolean",
  "error?": "string",
  entries: Entry.array(),
});

interface Alert {
  /** `ref|reason`: the same reason on the same item is one event for as long as it stays. */
  key: string;
  reason: BoardAlertReason;
  ref: string;
  number: number;
  title: string;
  repo: string;
}

export interface BoardAlertsOptions {
  logger: Logger;
  serverId: string;
  /** `board-alerts.json` under HOORSE_HOME. */
  file: string;
  now: () => number;
  /** The plugin's `board.mine`: its answer, or the refusal it threw. */
  read: (input: { since: number }, signal: AbortSignal) => Promise<unknown>;
  /** The clients connected now, with their last heartbeat. */
  presences: () => Iterable<[object, Presence]>;
  /** Some phone asked for Board alerts. */
  hasPhones: () => boolean;
  /** An Expo push to the phones that asked. */
  sendPhones: (payload: PushPayload, signal?: AbortSignal) => Promise<boolean>;
  /** A desktop whose OS sender refused: forget it until its next heartbeat. */
  forget: (source: object) => void;
  /** Runs `run` after `ms`; returns what cancels it. Timers by default. */
  after?: (ms: number, run: () => void) => () => void;
}

/** `board.mine` through the bridge, as the daemon's own read. */
export function readBoardMine(bridge: Pick<OpenCodeBridge, "call">): BoardAlertsOptions["read"] {
  const opencode = bridgeClient(bridge, ["session.read"]);
  return async (input, signal) =>
    (
      await opencode.rpc.call(
        { rpcID: "opencode-improved", method: "board.mine", input },
        { signal },
      )
    )?.output;
}

/** What an older plugin answers for a method it never registered. */
function unknownMethod(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return (
    Reflect.get(error, "type") === "rpc.method_not_found" ||
    /unknown rpc method/i.test(error.message)
  );
}

function localMidnight(at: number): number {
  const midnight = new Date(at);
  midnight.setHours(0, 0, 0, 0);
  return midnight.getTime();
}

/**
 * The new state, and the alerts that are new in this reading: the (ref, reason) pairs in Needs you that
 * the last recorded reading didn't have.
 */
function compare(
  previous: State | undefined,
  mine: typeof Mine.infer,
): { next: State; fresh: Alert[] } {
  const current = new Map<string, Alert>();
  for (const { group, reason, item } of mine.entries) {
    if (group !== "needs" || !isBoardAlertReason(reason)) continue;
    const key = `${item.ref}|${reason}`;
    current.set(key, {
      key,
      reason,
      ref: item.ref,
      number: item.number,
      title: item.title,
      repo: item.repo,
    });
  }
  const login = mine.login!;
  // No record, or another gh account's: this reading is the baseline, so a restart or an account
  // switch doesn't flood.
  if (previous === undefined || previous.login !== login)
    return { next: { v: 1, login, keys: [...current.keys()].slice(-MAX_KEYS) }, fresh: [] };
  const known = new Set(previous.keys);
  // A reading that is partial (GitHub answered some searches with errors) or stale may lack a pull
  // request that is still failing; forgetting it would alert again on the next whole reading.
  const partial = Boolean(mine.error) || mine.stale === true;
  const kept = partial ? previous.keys.filter((key) => !current.has(key)) : [];
  return {
    next: { v: 1, login, keys: [...kept, ...current.keys()].slice(-MAX_KEYS) },
    fresh: [...current.values()].filter((alert) => !known.has(alert.key)),
  };
}

/**
 * Tells a device when one of its pull requests starts failing checks or gets changes requested, or when
 * a review is requested from it (docs/notifications.md#board-alerts). It reads My work through the
 * plugin every five minutes, only while some device is opted in, and sends what is new since the last
 * read it recorded.
 */
export class BoardAlerts {
  private readonly after: NonNullable<BoardAlertsOptions["after"]>;
  private readonly controller = new AbortController();
  private cancel: (() => void) | undefined;
  private running: Promise<void> | undefined;
  private lastRead: number | undefined;
  /** The plugin doesn't know `board.mine`: no more reads until the daemon restarts. */
  private outdated = false;
  private closed = false;
  private failure: string | undefined;
  private state: Promise<State | undefined> | undefined;

  constructor(private readonly options: BoardAlertsOptions) {
    this.after =
      options.after ??
      ((ms, run) => {
        const timer = setTimeout(run, ms);
        return () => clearTimeout(timer);
      });
  }

  /** A device may have opted in: make sure a read is coming. Cheap, and safe to call on every heartbeat. */
  wake(): void {
    if (this.closed || this.outdated || this.cancel || this.running || !this.audience()) return;
    const due =
      this.lastRead === undefined
        ? 0
        : Math.max(0, this.lastRead + BOARD.navPollMs - this.options.now());
    this.schedule(due);
  }

  /** One pass: read, alert on what is new, and set the next timer if someone is still opted in. */
  poll(): Promise<void> {
    this.running ??= this.pass().finally(() => {
      this.running = undefined;
      if (!this.closed && !this.outdated && this.audience()) this.schedule(BOARD.navPollMs);
    });
    return this.running;
  }

  /** Resolves once no read is running. */
  async settled(): Promise<void> {
    await this.running;
  }

  async close(): Promise<void> {
    this.closed = true;
    this.cancel?.();
    this.cancel = undefined;
    this.controller.abort();
    await this.running;
  }

  private schedule(ms: number): void {
    this.cancel = this.after(ms, () => {
      this.cancel = undefined;
      void this.poll();
    });
  }

  /** Whether a read is worth its points: a phone that asked, or a desktop that can show it. */
  private audience(): boolean {
    return this.options.hasPhones() || this.desktops().length > 0;
  }

  /** The desktops that asked for Board alerts and have an OS sender that is listening. */
  private desktops(): { source: object; presence: Presence; active: boolean }[] {
    const now = this.options.now();
    return [...this.options.presences()].flatMap(([source, presence]) => {
      const { heartbeat } = presence;
      if (
        heartbeat.deviceType !== "web" ||
        !heartbeat.completionNotifications ||
        !heartbeat.boardNotifications ||
        !presence.send ||
        now - presence.receivedAt >= PRESENCE_MS
      )
        return [];
      return [{ source, presence, active: now - presence.lastActivityAt < PRESENCE_MS }];
    });
  }

  private loadState(): Promise<State | undefined> {
    this.state ??= loadPrivateJsonFile(
      this.options.file,
      State,
      this.options.logger,
      "Could not load Board alerts",
    );
    return this.state;
  }

  private async pass(): Promise<void> {
    if (this.closed || this.outdated || !this.audience()) return;
    const previous = await this.loadState();
    const mine = await this.readMine();
    if (this.closed || !mine) return;
    const { next, fresh } = compare(previous, mine);
    // Recorded before anything is sent, so a crash or a restart can't send one twice.
    this.state = Promise.resolve(next);
    try {
      writePrivateFileAtomicSync(this.options.file, JSON.stringify(next) + "\n");
    } catch (err) {
      this.options.logger.warn({ err }, "Could not save Board alerts");
    }
    for (const alert of fresh.slice(0, MAX_ALERTS_PER_READ)) {
      if (this.closed) return;
      try {
        await this.deliver(alert);
      } catch (err) {
        if (!this.closed) this.options.logger.warn({ err }, "Could not send a Board alert");
      }
    }
  }

  /** My work as the plugin answers it, or undefined when there is nothing to compare. */
  private async readMine(): Promise<typeof Mine.infer | undefined> {
    const { logger } = this.options;
    let answer: unknown;
    try {
      answer = await this.options.read(
        { since: localMidnight(this.options.now()) },
        this.controller.signal,
      );
    } catch (err) {
      if (this.closed) return undefined;
      if (unknownMethod(err)) {
        this.outdated = true;
        logger.info(
          "This host's plugin has no board.mine; Board alerts are off until the daemon restarts",
        );
        return undefined;
      }
      // One line per kind of failure, not one every five minutes.
      const message = getErrorMessage(err);
      if (message !== this.failure) logger.warn({ err }, "Board alerts could not read My work");
      this.failure = message;
      return undefined;
    } finally {
      this.lastRead = this.options.now();
    }
    this.failure = undefined;
    const mine = Mine(answer);
    if (mine instanceof type.errors) {
      logger.warn(
        { issues: mine.issues.map(({ path }) => path) },
        "Board alerts got an unreadable My work",
      );
      return undefined;
    }
    // Nothing to compare while gh can't read; the plugin answers that at no cost.
    return mine.gh === "ok" && mine.login ? mine : undefined;
  }

  /** The desktop in use gets it (any idle one too, when none is); a phone hears it unless that desktop is in use. */
  private async deliver(alert: Alert): Promise<void> {
    const notification = buildBoardAlertNotification({ serverId: this.options.serverId, ...alert });
    if (!notification) return;
    const desktops = this.desktops().sort(
      (a, b) => b.presence.lastActivityAt - a.presence.lastActivityAt,
    );
    const desktop = desktops[0];
    let shown = false;
    if (desktop) {
      const message: BoardNotificationMessage = {
        type: "notifications.board",
        payload: { id: `${alert.key}|${this.options.now()}`, notification },
      };
      shown = await desktop.presence.send!(message).catch(() => false);
      if (!shown) this.options.forget(desktop.source);
    }
    // Recent desktop activity suppresses the phone, as for a finished session; an idle desktop doesn't.
    if (shown && desktop?.active) return;
    if (this.options.hasPhones())
      await this.options.sendPhones(notification, this.controller.signal);
  }
}
