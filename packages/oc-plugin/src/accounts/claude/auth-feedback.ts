import type { SessionMessageInfo } from "@opencode/client";
import type { Plugin } from "@opencode/plugin";
import { ownService } from "../../runtime/own-service";
import { activeProxyPool } from "./lifecycle";

/**
 * Claude Code's own messages for a login it cannot use. It reports these locally, before any
 * request reaches cc-proxy, so the proxy cannot see them without this hook.
 */
const LOCAL_AUTH_ERROR =
  /Failed to authenticate|OAuth session expired|OAuth token (?:has been )?revoked|Please run \/login|Not logged in/u;
/** At most one check per account in this window, and never two at once. */
const CHECK_SPACING_MS = 60_000;
/** The hook holds the retry decision this long for a check; a renewal can take 45 s. */
const CHECK_WAIT_MS = 50_000;

export interface AuthFeedbackTarget {
  /** The account this process's proxy launch handed the session; null after an offline launch. */
  launchedAccount(sessionID: string): string | null | Promise<string | null>;
  /**
   * Check the account's login after Claude Code's own auth error there; the proxy marks it when
   * the check proves it dead (a renewal timeout on its expired login counts, given that error).
   */
  check(accountId: string): Promise<unknown>;
  /** Whether the account is held out of placement for a failed login. */
  failed(accountId: string): boolean | Promise<boolean>;
}

interface Shared {
  target?: AuthFeedbackTarget;
  checks: Map<string, { at: number; running?: Promise<void> }>;
}
const slot = Symbol.for("opencode-improved.claude.auth-feedback.v1");
const globals = globalThis as typeof globalThis & { [slot]?: Shared };
const shared = (): Shared => (globals[slot] ??= { checks: new Map() });

/** Private fixtures stand in for the owning proxy. */
export function setAuthFeedbackTarget(value: AuthFeedbackTarget | undefined): void {
  shared().target = value;
}

function currentTarget(): AuthFeedbackTarget | undefined {
  const override = shared().target;
  if (override) return override;
  const pool = activeProxyPool();
  return pool
    ? {
        launchedAccount: (id) => pool.launchedAccount(id),
        check: (id) => pool.check(id, { claudeAuthError: true }),
        failed: (id) => pool.auth.failed(id),
      }
    : undefined;
}

export function localAuthError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof error.message === "string" &&
    LOCAL_AUTH_ERROR.test(error.message)
  );
}

/**
 * Whether the turn that just failed produced output: assistant text or a tool call since its user
 * message. OpenCode retries with a fresh assistant message even then, so a retry would replay
 * work; Claude Code also reports an expired login mid-turn. Unreadable history counts as output.
 */
async function readHistory(sessionID: string): Promise<SessionMessageInfo[]> {
  const client = await ownService();
  return (await client.session.message.list({ sessionID, order: "desc", limit: 100 })).data;
}

/** `read` returns the session's messages newest first. */
export async function turnProducedOutput(
  sessionID: string,
  read: (sessionID: string) => Promise<SessionMessageInfo[]> = readHistory,
): Promise<boolean> {
  try {
    const messages = await read(sessionID);
    for (const message of messages) {
      if (message.type === "user") return false;
      if (
        message.type === "assistant" &&
        message.content.some(
          (part) => part.type === "tool" || (part.type === "text" && part.text.trim() !== ""),
        )
      )
        return true;
    }
  } catch {
    /* Fall through: without the history, never replay. */
  }
  return true;
}

/** One check per account at a time, at least a minute apart; resolves when it settles. */
function checkOnce(to: AuthFeedbackTarget, accountId: string): Promise<void> {
  const checks = shared().checks;
  const previous = checks.get(accountId);
  if (previous?.running) return previous.running;
  if (previous && Date.now() - previous.at < CHECK_SPACING_MS) return Promise.resolve();
  const entry: { at: number; running?: Promise<void> } = { at: Date.now() };
  entry.running = (async () => {
    try {
      await to.check(accountId);
    } catch {
      /* A failed check request is no verdict; the account keeps its state. */
    } finally {
      entry.running = undefined;
    }
  })();
  checks.set(accountId, entry);
  return entry.running;
}

/**
 * A Claude turn that ended in Claude Code's local auth error asks cc-proxy to check the account
 * its launch used. A failing check holds the account out; a turn that produced nothing yet is
 * retried once, and its relaunch is placed on the next account. A launch that used the offline
 * fallback never reached the proxy and has no launch record, unless an earlier proxied launch of
 * the same session left one. Only the OpenCode process that owns the proxy runs this.
 */
export async function registerClaudeAuthFeedback(ctx: Plugin.Context): Promise<void> {
  await ctx.session.hook(
    "retry",
    async (event) => {
      if (!localAuthError(event.error)) return;
      const to = currentTarget();
      const accountId = await to?.launchedAccount(event.sessionID);
      if (!to || !accountId) return;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const [, produced] = await Promise.all([
        Promise.race([
          checkOnce(to, accountId),
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, CHECK_WAIT_MS);
            timer.unref?.();
          }),
        ]),
        turnProducedOutput(event.sessionID),
      ]);
      clearTimeout(timer);
      // `attempt` names the retry being decided: 2 after the first failure. One relaunch only, and
      // only for a turn that produced nothing, so it repeats no side effect. Otherwise the check
      // still benches the account and the next turn's launch moves.
      const replay = event.attempt <= 2 && !produced && (await to.failed(accountId));
      if (replay) event.decision = { retry: true, delay: 0 };
    },
    { providerID: "claude-agent" },
  );
}
