// Cloudflare Access identity on the tunnel host (INTERFACES.md §2): the Cf-Access-Jwt-Assertion header, RS256 signed by
// a key from https://<team>/cdn-cgi/access/certs. A person signs in with their email; a native app without a sign-in
// sends its person's service token, which Access turns into a JWT whose common_name is the token's client id.
import type { People, Person } from "./people";

const LEEWAY_S = 60;
const REFETCH_MS = 60_000;

interface Jwk {
  kid?: string;
  kty?: string;
  alg?: string;
  n?: string;
  e?: string;
}

function base64urlJson(part: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/** The team's signing keys: cached, refetched for an unknown kid at most once a minute. */
export class AccessCerts {
  private keys = new Map<string, CryptoKey>();
  private fetchedAt = 0;
  private fetching: Promise<void> | undefined;
  constructor(
    private readonly certsUrl: (team: string) => string = (team) =>
      `https://${team}/cdn-cgi/access/certs`,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {}

  async key(team: string, kid: string): Promise<CryptoKey | undefined> {
    const known = this.keys.get(`${team} ${kid}`);
    if (known) return known;
    if (this.now() - this.fetchedAt < REFETCH_MS && !this.fetching) return undefined;
    this.fetching ??= this.refresh(team).finally(() => {
      this.fetching = undefined;
    });
    await this.fetching;
    return this.keys.get(`${team} ${kid}`);
  }

  private async refresh(team: string) {
    this.fetchedAt = this.now();
    let body: { keys?: Jwk[] };
    try {
      const response = await this.fetchImpl(this.certsUrl(team), {
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) throw new Error(`Access certs answered ${response.status}`);
      body = (await response.json()) as { keys?: Jwk[] };
    } catch (error) {
      // A failed fetch may be retried after a few seconds, not a minute.
      this.fetchedAt = this.now() - REFETCH_MS + 5_000;
      throw error;
    }
    const next = new Map<string, CryptoKey>();
    for (const jwk of body.keys ?? []) {
      if (!jwk.kid || jwk.kty !== "RSA" || !jwk.n || !jwk.e) continue;
      const key = await crypto.subtle.importKey(
        "jwk",
        { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", ext: true },
        { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
        false,
        ["verify"],
      );
      next.set(`${team} ${jwk.kid}`, key);
    }
    this.keys = next;
  }
}

export type AccessResult = { person: Person } | { refused: string };

/** Verifies an Access JWT and finds its person; the reason a refusal gives never includes the token. */
export async function verifyAccess(
  token: string | null,
  people: People,
  certs: AccessCerts,
  nowMs: number = Date.now(),
): Promise<AccessResult> {
  if (!token) return { refused: "no Access assertion" };
  const config = people.current();
  const parts = token.split(".");
  if (parts.length !== 3) return { refused: "malformed Access assertion" };
  const [headerPart, payloadPart, signaturePart] = parts as [string, string, string];
  const header = base64urlJson(headerPart);
  const claims = base64urlJson(payloadPart);
  if (!header || !claims) return { refused: "malformed Access assertion" };
  if (header.alg !== "RS256" || typeof header.kid !== "string")
    return { refused: "unsupported Access assertion" };
  let key: CryptoKey | undefined;
  try {
    key = await certs.key(config.access.team, header.kid);
  } catch {
    return { refused: "Access certs unavailable" };
  }
  if (!key) return { refused: "unknown Access signing key" };
  const valid = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    key,
    Buffer.from(signaturePart, "base64url"),
    new TextEncoder().encode(`${headerPart}.${payloadPart}`),
  );
  if (!valid) return { refused: "bad Access signature" };
  const wrong = claimProblem(claims, config.access, nowMs / 1000);
  if (wrong) return { refused: wrong };
  const person = personFor(claims, config.people);
  return person ? { person } : { refused: "not a household member" };
}

function claimProblem(
  claims: Record<string, unknown>,
  access: { team: string; aud: string[] },
  now: number,
): string | undefined {
  if (claims.iss !== `https://${access.team}`) return "wrong Access issuer";
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.some((value) => typeof value === "string" && access.aud.includes(value)))
    return "wrong Access audience";
  if (typeof claims.exp !== "number" || claims.exp + LEEWAY_S < now)
    return "expired Access assertion";
  if (typeof claims.nbf === "number" && claims.nbf - LEEWAY_S > now)
    return "Access assertion not yet valid";
  return undefined;
}

/** A sign-in's email, or a service token's client id (`common_name`), names the person. */
function personFor(claims: Record<string, unknown>, people: Person[]): Person | undefined {
  if (typeof claims.email === "string" && claims.email) {
    const email = claims.email.toLowerCase();
    return people.find((candidate) => candidate.email === email);
  }
  const commonName = claims.common_name;
  if (typeof commonName !== "string" || !commonName) return undefined;
  return people.find((candidate) => candidate.serviceTokens.includes(commonName));
}
