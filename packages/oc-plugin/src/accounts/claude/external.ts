import { readFile } from "node:fs/promises";
import type { startApp } from "cc-proxy";
import {
  assertIsolatedRoot,
  assertIsolatedUrl,
  type CheckResult,
  type QuotaResponse,
} from "cc-proxy/control";
import { subscribeSwitches } from "./events";

type Started = Awaited<ReturnType<typeof startApp>>["pool"];

/**
 * What the plugin reads off the pool: the one `startApp` returns, or an external one (see
 * externalPool). The two reads an in-process pool answers at once may take a request.
 */
export interface ProxyPool extends Pick<Started, "quota" | "check" | "subscribe"> {
  /** The account this host's last launch of the session went to; null when there is none. */
  launchedAccount(sessionId: string): string | null | Promise<string | null>;
  /** Whether the account is held out of placement for a failed login. */
  readonly auth: { failed(accountId: string): boolean | Promise<boolean> };
  /** Reads the pool again before a caller uses `quota()`; only a pool in another process has it. */
  refresh?(): Promise<void>;
}

/** A read of the pool host answered with a failure status; the number is all it carries. */
export class ExternalPoolError extends Error {
  constructor(readonly status: number) {
    super("cc-proxy pool host did not answer a read");
  }
}

/** A read answers at once; a check may renew a login, which takes up to 45 s. */
const READ_MS = 10_000;
const CHECK_MS = 120_000;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/**
 * The pool of a cc-proxy pool host, which runs as its own process (cc-proxy `host/`), read over its
 * control API with the API token in the root: what `OPENCODE_IMPROVED_CC_PROXY_OWNER=external`
 * selects, so an OpenCode restart never stops the pool. Every method is the in-process pool's.
 * A host that does not answer is an error for `refresh` and `check`, and no verdict for
 * `launchedAccount` and `auth.failed`: the caller then does nothing, as it does for a pool that
 * has no record.
 */
export function externalPool(o: { url: string; tokenPath: string }): ProxyPool {
  const base = `${o.url.replace(/\/$/, "")}/cc/v1`;
  let token: string | undefined;
  let last: QuotaResponse | undefined;
  async function request(path: string, timeoutMs: number, init: RequestInit = {}) {
    assertIsolatedRoot(o.tokenPath);
    assertIsolatedUrl(o.url);
    token ||= (await readFile(o.tokenPath, "utf8")).trim();
    if (!token) throw new Error("Missing cc-proxy API token");
    const response = await fetch(base + path, {
      ...init,
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    // The host may have a new token: read the file again next time.
    if (response.status === 401) token = undefined;
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new ExternalPoolError(response.status);
    }
    return (await response.json()) as unknown;
  }
  return {
    quota() {
      if (!last) throw new Error("the cc-proxy pool host has not been read");
      return last;
    },
    async refresh() {
      const value = await request("/quota", READ_MS);
      if (!isRecord(value) || !Array.isArray(value.accounts)) throw new ExternalPoolError(0);
      last = value as unknown as QuotaResponse;
    },
    async check(accountId, opts) {
      const query = opts?.claudeAuthError ? "?claudeAuthError=true" : "";
      return (await request(`/accounts/${encodeURIComponent(accountId)}/check${query}`, CHECK_MS, {
        method: "POST",
      })) as CheckResult;
    },
    async launchedAccount(sessionId) {
      try {
        const value = await request(`/launches/${encodeURIComponent(sessionId)}`, READ_MS);
        return isRecord(value) && typeof value.accountId === "string" ? value.accountId : null;
      } catch {
        return null;
      }
    },
    auth: {
      async failed(accountId) {
        try {
          const value = await request(`/accounts/${encodeURIComponent(accountId)}/auth`, READ_MS);
          return isRecord(value) && value.failed === true;
        } catch {
          return false;
        }
      },
    },
    subscribe(listener) {
      const stream = subscribeSwitches({
        url: o.url,
        tokenPath: o.tokenPath,
        event: (value) => {
          if (isRecord(value) && typeof value.type === "string") listener(value as never);
        },
        // The stream carries no snapshot and misses what happens while it is down, so each
        // connection tells the viewer to read again. The relay forwards only `type` and `at`.
        changed: (connected) => {
          if (connected) listener({ type: "quota", at: Date.now() } as never);
        },
      });
      return () => void stream.close();
    },
  };
}
