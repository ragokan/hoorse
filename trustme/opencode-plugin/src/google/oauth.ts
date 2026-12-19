// Google OAuth for Trustme's per-person Google tools. The OAuth client and each person's token
// live in host config under the instance root (never in the repo):
//
//   <root>/google/client.json          { clientId, clientSecret, redirectUri, endpoints? }
//   <root>/google/tokens/<person>.json { email, sub?, refreshToken, scopes, connectedAt, ... }
//
// The connect flow (trustme/instance/google.ts) uses the same functions as the plugin's token
// refresh, so authorization, token exchange and rotation are one implementation.
import { isRecord } from "../record";
import { chmod, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export type GoogleConnector = "gmail" | "calendar";

export interface GoogleEndpoints {
  authorize: string;
  token: string;
  revoke: string;
  userinfo: string;
  gmail: string;
  calendar: string;
}

export const GOOGLE_ENDPOINTS: GoogleEndpoints = {
  authorize: "https://accounts.google.com/o/oauth2/v2/auth",
  token: "https://oauth2.googleapis.com/token",
  revoke: "https://oauth2.googleapis.com/revoke",
  userinfo: "https://openidconnect.googleapis.com/v1/userinfo",
  gmail: "https://gmailmcp.googleapis.com/mcp/v1",
  calendar: "https://calendarmcp.googleapis.com/mcp/v1",
};

const ENDPOINT_KEYS = [
  "authorize",
  "token",
  "revoke",
  "userinfo",
  "gmail",
  "calendar",
] as const satisfies ReadonlyArray<keyof GoogleEndpoints>;

export const GOOGLE_SCOPES = {
  gmail: ["https://www.googleapis.com/auth/gmail.modify"],
  calendar: [
    "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
    "https://www.googleapis.com/auth/calendar.events",
    "https://www.googleapis.com/auth/calendar.events.freebusy",
  ],
} as const;

export const GOOGLE_REQUIRED_SCOPES = [
  ...new Set(["openid", "email", ...GOOGLE_SCOPES.gmail, ...GOOGLE_SCOPES.calendar]),
];

export interface GoogleClientConfig {
  clientId: string;
  clientSecret?: string;
  redirectUri: string;
  endpoints: GoogleEndpoints;
}

export interface GoogleTokenResponse {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
  refresh_token_expires_in?: number;
  scope?: string;
  token_type: string;
}

export interface GoogleTokenRecord {
  email: string;
  sub?: string;
  refreshToken: string;
  scopes: string[];
  connectedAt: number;
  refreshTokenExpiresAt?: number | null;
  redirectUri?: string;
}

export type GoogleAuthReason =
  | "config"
  | "consent"
  | "state"
  | "invalid_grant"
  | "unavailable"
  | "store";

export class GoogleAuthError extends Error {
  constructor(readonly reason: GoogleAuthReason) {
    super("Google connection failed: " + reason);
    this.name = "GoogleAuthError";
  }
}

const PERSON_ID = /^[a-z0-9-]{1,32}$/;

export function googlePersonDir(googleDir: string, personId: string): string {
  if (!PERSON_ID.test(personId)) throw new GoogleAuthError("config");
  return join(googleDir, "tokens", personId + ".json");
}

const text = (value: unknown, max: number): string | undefined =>
  typeof value === "string" && value.length > 0 && value.length <= max ? value : undefined;

const isUrl = (value: string): boolean => {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
};

export function parseClientConfig(value: unknown): GoogleClientConfig {
  if (!isRecord(value)) throw new GoogleAuthError("config");
  const clientId = text(value.clientId, 512);
  const redirectUri = text(value.redirectUri, 2048);
  if (!clientId || !redirectUri || !isUrl(redirectUri)) throw new GoogleAuthError("config");
  const clientSecret =
    value.clientSecret === undefined || value.clientSecret === ""
      ? undefined
      : text(value.clientSecret, 512);
  if (value.clientSecret !== undefined && value.clientSecret !== "" && !clientSecret)
    throw new GoogleAuthError("config");
  const endpoints: GoogleEndpoints = { ...GOOGLE_ENDPOINTS };
  if (value.endpoints !== undefined) {
    if (!isRecord(value.endpoints)) throw new GoogleAuthError("config");
    for (const key of ENDPOINT_KEYS) {
      const override = value.endpoints[key];
      if (override === undefined) continue;
      const url = text(override, 2048);
      if (!url || !isUrl(url)) throw new GoogleAuthError("config");
      endpoints[key] = url;
    }
  }
  return {
    clientId,
    ...(clientSecret === undefined ? {} : { clientSecret }),
    redirectUri,
    endpoints,
  };
}

export async function readClientConfig(googleDir: string): Promise<GoogleClientConfig> {
  let raw: string;
  try {
    raw = await readFile(join(googleDir, "client.json"), "utf8");
  } catch {
    throw new GoogleAuthError("config");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new GoogleAuthError("config");
  }
  return parseClientConfig(parsed);
}

function parseTokenRecord(value: unknown): GoogleTokenRecord | undefined {
  if (!isRecord(value)) return undefined;
  const email = text(value.email, 320);
  const refreshToken = text(value.refreshToken, 8192);
  if (!email || !refreshToken) return undefined;
  const scopes = Array.isArray(value.scopes)
    ? value.scopes.filter((scope): scope is string => typeof scope === "string")
    : [];
  const connectedAt = typeof value.connectedAt === "number" ? value.connectedAt : 0;
  const sub = text(value.sub, 255);
  const redirectUri = text(value.redirectUri, 2048);
  const refreshTokenExpiresAt =
    typeof value.refreshTokenExpiresAt === "number" || value.refreshTokenExpiresAt === null
      ? value.refreshTokenExpiresAt
      : undefined;
  return {
    email,
    ...(sub === undefined ? {} : { sub }),
    refreshToken,
    scopes,
    connectedAt,
    ...(refreshTokenExpiresAt === undefined ? {} : { refreshTokenExpiresAt }),
    ...(redirectUri === undefined ? {} : { redirectUri }),
  };
}

export async function readTokenRecord(
  googleDir: string,
  personId: string,
): Promise<GoogleTokenRecord | undefined> {
  const path = googlePersonDir(googleDir, personId);
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new GoogleAuthError("store");
  }
  const record = parseTokenRecord(parsed);
  if (!record) throw new GoogleAuthError("store");
  return record;
}

export async function writeTokenRecord(
  googleDir: string,
  personId: string,
  record: GoogleTokenRecord,
): Promise<void> {
  const path = googlePersonDir(googleDir, personId);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = path + "." + crypto.randomUUID() + ".tmp";
  await writeFile(temporary, JSON.stringify(record, null, 2) + "\n", { mode: 0o600 });
  await rename(temporary, path);
  await chmod(path, 0o600);
}

export async function removeTokenRecord(googleDir: string, personId: string): Promise<void> {
  const path = googlePersonDir(googleDir, personId);
  await unlink(path).catch(() => null);
}

export const randomUrlToken = () =>
  Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");

export const pkceChallenge = (verifier: string) =>
  new Bun.CryptoHasher("sha256").update(verifier).digest("base64url");

export function authorizeUrl(
  config: GoogleClientConfig,
  state: string,
  verifier: string,
  scopes: readonly string[] = GOOGLE_REQUIRED_SCOPES,
): string {
  const url = new URL(config.endpoints.authorize);
  url.search = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: "code",
    scope: scopes.join(" "),
    access_type: "offline",
    prompt: "consent select_account",
    state,
    code_challenge: pkceChallenge(verifier),
    code_challenge_method: "S256",
  }).toString();
  return url.href;
}

type Fetch = typeof fetch;

async function requestJson(
  url: string,
  init: RequestInit,
  options: { fetchImpl?: Fetch; signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<{ status: number; ok: boolean; body: unknown }> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeout = AbortSignal.timeout(options.timeoutMs ?? 10_000);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  let response: Response;
  try {
    response = await fetchImpl(url, { ...init, signal, redirect: "error" });
  } catch {
    throw new GoogleAuthError("unavailable");
  }
  let body: unknown;
  if (response.ok) {
    try {
      body = await response.json();
    } catch {
      throw new GoogleAuthError("unavailable");
    }
  } else {
    body = await response.json().catch(() => null);
    void response.body?.cancel().catch(() => null);
  }
  return { status: response.status, ok: response.ok, body };
}

function parseTokenResponse(body: unknown): GoogleTokenResponse {
  if (!isRecord(body)) throw new GoogleAuthError("unavailable");
  const accessToken = text(body.access_token, 8192);
  const tokenType = text(body.token_type, 50);
  const expiresIn = typeof body.expires_in === "number" ? body.expires_in : undefined;
  if (!accessToken || !tokenType || tokenType.toLowerCase() !== "bearer" || !expiresIn)
    throw new GoogleAuthError("unavailable");
  const refreshToken =
    body.refresh_token === undefined ? undefined : text(body.refresh_token, 8192);
  if (body.refresh_token !== undefined && !refreshToken) throw new GoogleAuthError("unavailable");
  const refreshExpiresIn =
    typeof body.refresh_token_expires_in === "number" ? body.refresh_token_expires_in : undefined;
  const scope =
    typeof body.scope === "string" && body.scope.length <= 8192 ? body.scope : undefined;
  return {
    access_token: accessToken,
    expires_in: expiresIn,
    token_type: tokenType,
    ...(refreshToken === undefined ? {} : { refresh_token: refreshToken }),
    ...(refreshExpiresIn === undefined ? {} : { refresh_token_expires_in: refreshExpiresIn }),
    ...(scope === undefined ? {} : { scope }),
  };
}

function oauthFailure(body: unknown): GoogleAuthError {
  if (isRecord(body) && body.error === "invalid_grant") return new GoogleAuthError("invalid_grant");
  return new GoogleAuthError("unavailable");
}

async function tokenRequest(
  config: GoogleClientConfig,
  params: Record<string, string>,
  options: { fetchImpl?: Fetch; signal?: AbortSignal },
): Promise<GoogleTokenResponse> {
  const body = new URLSearchParams({
    ...params,
    client_id: config.clientId,
    ...(config.clientSecret === undefined ? {} : { client_secret: config.clientSecret }),
  });
  const result = await requestJson(
    config.endpoints.token,
    {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    },
    options,
  );
  if (!result.ok)
    throw result.status === 400 || result.status === 401
      ? oauthFailure(result.body)
      : new GoogleAuthError("unavailable");
  return parseTokenResponse(result.body);
}

export function exchangeCode(
  config: GoogleClientConfig,
  code: string,
  verifier: string,
  options: { fetchImpl?: Fetch; signal?: AbortSignal } = {},
): Promise<GoogleTokenResponse> {
  return tokenRequest(
    config,
    {
      grant_type: "authorization_code",
      code,
      code_verifier: verifier,
      redirect_uri: config.redirectUri,
    },
    options,
  );
}

export function refreshAccessToken(
  config: GoogleClientConfig,
  refreshToken: string,
  options: { fetchImpl?: Fetch; signal?: AbortSignal } = {},
): Promise<GoogleTokenResponse> {
  return tokenRequest(
    config,
    { grant_type: "refresh_token", refresh_token: refreshToken },
    options,
  );
}

export function fetchIdentity(
  config: GoogleClientConfig,
  accessToken: string,
  options: { fetchImpl?: Fetch; signal?: AbortSignal } = {},
): Promise<{ sub: string; email: string }> {
  return requestJson(
    config.endpoints.userinfo,
    { method: "GET", headers: { authorization: "Bearer " + accessToken } },
    options,
  ).then((result) => {
    if (!result.ok || !isRecord(result.body))
      throw new GoogleAuthError(result.status === 401 ? "consent" : "unavailable");
    const sub = text(result.body.sub, 255);
    const email = text(result.body.email, 320);
    if (!sub || !email || result.body.email_verified !== true) throw new GoogleAuthError("consent");
    return { sub, email };
  });
}

export function revokeGoogleToken(
  config: GoogleClientConfig,
  refreshToken: string,
  options: { fetchImpl?: Fetch; signal?: AbortSignal } = {},
): Promise<void> {
  return requestJson(
    config.endpoints.revoke,
    {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: refreshToken }).toString(),
    },
    options,
  ).then((result) => {
    if (result.ok) return;
    if (result.status === 400 && isRecord(result.body) && result.body.error === "invalid_token")
      return;
    throw new GoogleAuthError(
      result.status === 400 && isRecord(result.body) && result.body.error === "invalid_grant"
        ? "invalid_grant"
        : "unavailable",
    );
  });
}

export function scopesFromToken(scope: string | undefined, fallback: readonly string[]): string[] {
  if (!scope) return [...fallback];
  const known = new Set([
    ...GOOGLE_REQUIRED_SCOPES,
    "https://www.googleapis.com/auth/userinfo.email",
    "https://www.googleapis.com/auth/userinfo.profile",
  ]);
  const scopes = [...new Set(scope.split(/\s+/).filter((value) => known.has(value)))];
  return scopes.length > 0 ? scopes : [...fallback];
}

export function supportsConnector(scopes: readonly string[], connector: GoogleConnector): boolean {
  return GOOGLE_SCOPES[connector].every((scope) => scopes.includes(scope));
}
