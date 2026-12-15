import { matchesLocalCredential } from "./local-credential.js";
import { createPasswordCheck, type PasswordCheck } from "./password-check.js";

export const DAEMON_PASSWORD_BCRYPT_COST = 12;

export interface DaemonAuthConfig {
  /** The bcrypt hash of the daemon password. */
  password?: string;
}

/** What a daemon run admits with: every password check goes through its one `passwordCheck`. */
export interface DaemonAuth {
  /** Null when the daemon has no password. */
  passwordCheck: PasswordCheck | null;
  localCredential: () => string | null;
}

interface BearerAuthRejectContext {
  path: string;
  method: string;
  /** Whether the request sent an Authorization header at all, whatever its scheme or value. */
  hasCredentials: boolean;
  /** The password went unchecked because too many checks already wait. */
  throttled: boolean;
}

interface BearerValidationInput {
  password: string;
  token: string;
}

export async function isBearerTokenValidAsync(input: BearerValidationInput): Promise<boolean> {
  try {
    // bcryptjs truncated at 72 bytes; Bun otherwise prehashes longer passwords.
    return await Bun.password.verify(
      Buffer.from(input.token).subarray(0, 72),
      input.password,
      "bcrypt",
    );
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "PASSWORD_INVALID_ENCODING"
    )
      return false;
    throw error;
  }
}

export function createDaemonPasswordCheck(passwordHash: string): PasswordCheck {
  return createPasswordCheck({
    verify: (password) => isBearerTokenValidAsync({ password: passwordHash, token: password }),
  });
}

export function hashDaemonPassword(password: string): string {
  return Bun.password.hashSync(Buffer.from(password).subarray(0, 72), {
    algorithm: "bcrypt",
    cost: DAEMON_PASSWORD_BCRYPT_COST,
  });
}

export function extractHttpBearerToken(value: string | undefined): string | null {
  if (!value) {
    return null;
  }
  const [scheme, ...tokenParts] = value.trim().split(/\s+/);
  if (scheme !== "Bearer" || tokenParts.length !== 1) {
    return null;
  }
  return tokenParts[0] ?? null;
}

export function extractWsBearerProtocol(value: string | undefined): string | null {
  if (!value) {
    return null;
  }

  for (const protocol of value.split(",")) {
    const trimmed = protocol.trim();
    const segments = trimmed.split(".");
    if (segments[0] === "hoorse" && segments[1] === "bearer" && segments.length >= 3) {
      return trimmed;
    }
  }

  return null;
}

export async function requireHttpBearer(input: {
  request: Request;
  auth: DaemonAuth;
  /** The remote address, or `local` for a Unix socket. */
  peer: string;
  onReject?: (context: BearerAuthRejectContext) => void;
}): Promise<Response | null> {
  const { request, auth, peer, onReject } = input;
  const path = new URL(request.url).pathname;
  if (!auth.passwordCheck || isBearerFreeRoute(path)) return null;
  const authorization = request.headers.get("authorization") ?? undefined;
  const token = extractHttpBearerToken(authorization);
  const credential = path === "/api/status" ? auth.localCredential() : null;
  if (credential && token !== null && matchesLocalCredential(credential, token)) return null;
  const outcome =
    token === null ? "rejected" : await auth.passwordCheck.check({ password: token, peer });
  if (outcome === "accepted") return null;
  onReject?.({
    path,
    method: request.method,
    hasCredentials: authorization !== undefined && authorization.trim() !== "",
    throttled: outcome === "busy",
  });
  if (outcome === "busy") {
    return Response.json({ error: "Too many password attempts" }, { status: 429 });
  }
  return Response.json({ error: "Unauthorized" }, { status: 401 });
}

const SELF_AUTHENTICATING_ROUTES = new Set(["/api/files/download"]);

function isBearerFreeRoute(path: string): boolean {
  return path === "/api/health" || SELF_AUTHENTICATING_ROUTES.has(path);
}
