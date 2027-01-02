// The Google connect flow behind Settings → Providers & Google (daemon/google.ts runs it): the consent address, the
// exchange of Google's redirect for a person's token file, and disconnecting. The OAuth client is
// <root>/google/client.json ({ clientId, clientSecret, redirectUri }, 0600) and each token file is
// <root>/google/tokens/<person>.json (0600). Tokens never appear in the repo or in output.
import {
  authorizeUrl,
  exchangeCode,
  fetchIdentity,
  GoogleAuthError,
  GOOGLE_REQUIRED_SCOPES,
  randomUrlToken,
  readClientConfig,
  readTokenRecord,
  removeTokenRecord,
  revokeGoogleToken,
  scopesFromToken,
  supportsConnector,
  writeTokenRecord,
  type GoogleClientConfig,
  type GoogleTokenRecord,
} from "../opencode-plugin/src/google/oauth";

const PERSON_ID = /^[a-z0-9-]{1,32}$/;

export interface ConnectBegin {
  state: string;
  verifier: string;
  url: string;
  config: GoogleClientConfig;
}

export function beginConnect(config: GoogleClientConfig): ConnectBegin {
  const state = randomUrlToken();
  const verifier = randomUrlToken();
  return { state, verifier, url: authorizeUrl(config, state, verifier), config };
}

/** The authorization code in Google's redirect, checking state. */
export function redirectCode(redirect: URL, state: string): string {
  const states = redirect.searchParams.getAll("state");
  if (states.length !== 1 || states[0] !== state) throw new GoogleAuthError("state");
  if (redirect.searchParams.has("error")) throw new GoogleAuthError("consent");
  const codes = redirect.searchParams.getAll("code");
  if (codes.length !== 1 || !codes[0] || codes[0].length > 4096) throw new GoogleAuthError("state");
  return codes[0];
}

export async function finishConnect(
  googleDir: string,
  personId: string,
  begun: ConnectBegin,
  redirect: URL,
  options: { fetchImpl?: typeof fetch; now?: number } = {},
): Promise<GoogleTokenRecord> {
  if (!PERSON_ID.test(personId)) throw new GoogleAuthError("config");
  const code = redirectCode(redirect, begun.state);
  const token = await exchangeCode(begun.config, code, begun.verifier, options);
  if (!token.refresh_token) throw new GoogleAuthError("consent");
  const scopes = scopesFromToken(token.scope, GOOGLE_REQUIRED_SCOPES);
  if (!supportsConnector(scopes, "gmail") && !supportsConnector(scopes, "calendar"))
    throw new GoogleAuthError("consent");
  const identity = await fetchIdentity(begun.config, token.access_token, options);
  const now = options.now ?? Date.now();
  const record: GoogleTokenRecord = {
    email: identity.email,
    sub: identity.sub,
    refreshToken: token.refresh_token,
    scopes,
    connectedAt: now,
    refreshTokenExpiresAt:
      token.refresh_token_expires_in === undefined
        ? null
        : now + token.refresh_token_expires_in * 1000,
    redirectUri: begun.config.redirectUri,
  };
  writeTokenRecord(googleDir, personId, record);
  return record;
}

export async function disconnectGoogle(
  googleDir: string,
  personId: string,
  options: { fetchImpl?: typeof fetch; client?: GoogleClientConfig } = {},
): Promise<"revoked" | "not_connected"> {
  if (!PERSON_ID.test(personId)) throw new GoogleAuthError("config");
  const record = await readTokenRecord(googleDir, personId);
  if (!record) return "not_connected";
  const config = options.client ?? (await readClientConfig(googleDir));
  await revokeGoogleToken(config, record.refreshToken, options);
  await removeTokenRecord(googleDir, personId);
  return "revoked";
}
