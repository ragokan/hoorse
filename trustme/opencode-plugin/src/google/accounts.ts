// The Google account a turn uses: the turn author's own connection under <root>/google. Access
// tokens are cached in memory per process; refresh tokens stay in the person's token file and a
// rotated refresh token is written back.
import {
  GoogleAuthError,
  readClientConfig,
  readTokenRecord,
  refreshAccessToken,
  scopesFromToken,
  supportsConnector,
  writeTokenRecord,
  type GoogleClientConfig,
  type GoogleConnector,
  type GoogleTokenRecord,
} from "./oauth";

export interface GoogleAccess {
  token: string;
  scopes: readonly string[];
  config: GoogleClientConfig;
}

interface CachedToken {
  token: string;
  expiresAt: number;
  scopes: readonly string[];
}

const EXPIRY_MARGIN_MS = 30_000;

export class GoogleAccounts {
  private readonly cache = new Map<string, CachedToken>();

  constructor(private readonly googleDir: string) {}

  async access(
    personId: string,
    connector: GoogleConnector,
    options: { signal?: AbortSignal; fetchImpl?: typeof fetch } = {},
  ): Promise<GoogleAccess> {
    const config = await readClientConfig(this.googleDir);
    const record = await readTokenRecord(this.googleDir, personId);
    if (!record) throw new GoogleAuthError("consent");
    if (record.refreshTokenExpiresAt && record.refreshTokenExpiresAt <= Date.now())
      throw new GoogleAuthError("consent");
    if (!supportsConnector(record.scopes, connector)) throw new GoogleAuthError("consent");
    const key = this.googleDir + "\u0000" + personId;
    const cached = this.cache.get(key);
    if (cached && cached.expiresAt > Date.now() + EXPIRY_MARGIN_MS)
      return { token: cached.token, scopes: cached.scopes, config };
    const refreshed = await refreshAccessToken(config, record.refreshToken, options);
    const scopes = refreshed.scope
      ? scopesFromToken(refreshed.scope, record.scopes)
      : record.scopes;
    if (!supportsConnector(scopes, connector)) throw new GoogleAuthError("consent");
    const updated: GoogleTokenRecord = {
      ...record,
      scopes,
      refreshToken: refreshed.refresh_token ?? record.refreshToken,
      ...(refreshed.refresh_token_expires_in !== undefined
        ? { refreshTokenExpiresAt: Date.now() + refreshed.refresh_token_expires_in * 1000 }
        : {}),
    };
    if (
      updated.refreshToken !== record.refreshToken ||
      refreshed.scope !== undefined ||
      refreshed.refresh_token_expires_in !== undefined
    ) {
      await writeTokenRecord(this.googleDir, personId, updated);
    }
    const expiresAt = Date.now() + refreshed.expires_in * 1000;
    this.cache.set(key, { token: refreshed.access_token, expiresAt, scopes });
    return { token: refreshed.access_token, scopes, config };
  }
}
