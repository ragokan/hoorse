// Sign-in: the code the person typed becomes this device's credential. `POST /trustme/device/redeem { code, name, platform }`
// answers `{ token }` (the daemon keeps only its hash). The call uses the platform's fetch, on the server's addresses in order:
// one that can't be reached, or where something else answers in the daemon's place (the tunnel's sign-in redirect while the
// device path has no bypass, a proxy's error page, a refusal of an address the daemon doesn't redeem on), moves on to the next;
// the daemon's own answer (a token, a refused code, a rate limit) is final.
import { redeemUrls } from "./host";
import type { TrustmeServer } from "./types";

export type RedeemFailure = "wrong" | "rate-limited" | "unreachable" | "unexpected";

export const WRONG_CODE_TEXT = "That code is wrong or has expired";
const MESSAGES: Record<RedeemFailure, string> = {
  wrong: WRONG_CODE_TEXT,
  "rate-limited": "Too many tries. Wait a minute and try again.",
  unreachable: "Trustme can't be reached. Check your connection and try again.",
  unexpected: "Trustme did not accept the code. Try again.",
};

export class RedeemError extends Error {
  constructor(readonly reason: RedeemFailure, message?: string) {
    super(message ?? MESSAGES[reason]);
    this.name = "RedeemError";
  }
}

export interface RedeemInput {
  /** The canonical code (code.ts `normalizeCode`). */
  code: string;
  /** What the person's device list calls this device. */
  name: string;
  platform: string;
}

const REQUEST_TIMEOUT_MS = 12_000;

async function post(url: string, body: string, request: typeof fetch): Promise<Response> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await request(url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body,
      redirect: "manual",
      signal: abort.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

async function tokenOf(response: Response): Promise<string> {
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new RedeemError("unexpected");
  }
  const token = body && typeof body === "object" ? Reflect.get(body, "token") : undefined;
  if (typeof token !== "string" || !token) throw new RedeemError("unexpected");
  return token;
}

/** The daemon's own words for a refused code, when it sends them; else ours. */
async function refusalOf(response: Response): Promise<RedeemError> {
  if (response.status === 429) return new RedeemError("rate-limited");
  if (response.status !== 400) return new RedeemError("unexpected");
  const body: unknown = await response.json().catch(() => null);
  const text = body && typeof body === "object" ? Reflect.get(body, "error") : undefined;
  return new RedeemError("wrong", typeof text === "string" && text ? text : undefined);
}

/** The redeem endpoint's own reply: JSON, not redirected, and a token, a refused code or a rate limit. */
function fromDaemon(response: Response): boolean {
  // A redirect, followed or not (`redirect: "manual"` where the platform honours it), leads away from the daemon.
  if (response.redirected) return false;
  if (response.status !== 200 && response.status !== 400 && response.status !== 429) return false;
  return (response.headers.get("content-type") ?? "").includes("application/json");
}

/** Redeems `input.code` into a device token, or throws a `RedeemError` whose message is for the person. */
export async function redeemDeviceCode(server: TrustmeServer, input: RedeemInput, request: typeof fetch = fetch): Promise<string> {
  const body = JSON.stringify({ code: input.code, name: input.name, platform: input.platform });
  for (const url of redeemUrls(server)) {
    let response: Response;
    try {
      response = await post(url, body, request);
    } catch {
      continue;
    }
    if (!fromDaemon(response)) continue;
    if (response.ok) return tokenOf(response);
    throw await refusalOf(response);
  }
  throw new RedeemError("unreachable");
}
