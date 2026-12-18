// Settings → Providers & Google (`trustme.google.{list,connect,disconnect}`): each person's own Google account, which the
// Trustme plugin's Gmail and Calendar tools use in that person's turns. The connect flow is trustme/instance/google.ts's
// (the same OAuth client in <root>/google/client.json, the same token file <root>/google/tokens/<person>.json, 0600);
// here the daemon takes Google's answer itself: `connect` returns the consent address, and the browser comes back to the
// client's redirect address on the tunnel host, where the person's Access identity must be the one who started it.
// No token reaches a reply or a log line.
import { join } from "node:path";
import {
  GoogleAuthError,
  readClientConfig,
  readTokenRecord,
  removeTokenRecord,
  supportsConnector,
  type GoogleAuthReason,
  type GoogleConnector,
  type GoogleTokenRecord,
} from "../opencode-plugin/src/google/oauth";
import {
  beginConnect,
  disconnectGoogle,
  finishConnect,
  type ConnectBegin,
} from "../instance/google";
import { AgentError } from "./agents";
import type { Person } from "./people";

/** How long a consent page may take before its answer is refused. */
export const CONSENT_TTL_MS = 10 * 60_000;

const REASONS: Record<GoogleAuthReason, string> = {
  config: "Google sign-in isn't set up on this Trustme host yet",
  consent: "Google sign-in was cancelled, or Gmail and Calendar weren't allowed",
  state: "That Google sign-in has expired: start again from Settings",
  invalid_grant: "Google didn't accept the sign-in: start again from Settings",
  unavailable: "Google couldn't be reached: try again in a moment",
  store: "The Google connection couldn't be read or saved on this host",
};

export interface GoogleConnectionView {
  email: string;
  services: GoogleConnector[];
  connectedAt: number;
  status: "connected" | "needs_reconnect";
}

export interface AgentGoogleUse {
  directory: string;
  name: string;
  gmail: boolean;
  calendar: boolean;
}

export interface GoogleConnectionsOptions {
  root: string;
  fetch?: typeof fetch;
  now?: () => number;
}

interface Pending {
  person: string;
  begun: ConnectBegin;
  expiresAt: number;
}

const reasonOf = (error: unknown) =>
  error instanceof GoogleAuthError ? REASONS[error.reason] : undefined;

function viewOf(record: GoogleTokenRecord, now: number): GoogleConnectionView {
  const services = (["gmail", "calendar"] as const).filter((service) =>
    supportsConnector(record.scopes, service),
  );
  const expired =
    typeof record.refreshTokenExpiresAt === "number" && record.refreshTokenExpiresAt <= now;
  return {
    email: record.email,
    services,
    connectedAt: record.connectedAt,
    status: expired ? "needs_reconnect" : "connected",
  };
}

function page(status: number, title: string, text: string): Response {
  const escape = (value: string) =>
    value.replace(/[&<>"']/g, (letter) => `&#${letter.charCodeAt(0)};`);
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)}</title><style>body{font:16px system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1.5rem;line-height:1.5}</style></head><body><h1>${escape(title)}</h1><p>${escape(text)}</p></body></html>`;
  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export class GoogleConnections {
  readonly googleDir: string;
  private readonly fetch: typeof fetch;
  private readonly now: () => number;
  /** Consent pages in flight, by their state. */
  private readonly pending = new Map<string, Pending>();

  constructor(options: GoogleConnectionsOptions) {
    this.googleDir = join(options.root, "google");
    this.fetch = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
  }

  async list(
    person: Person,
    usedBy: AgentGoogleUse[],
  ): Promise<{ connection: GoogleConnectionView | null; usedBy: AgentGoogleUse[] }> {
    let record: GoogleTokenRecord | undefined;
    try {
      record = await readTokenRecord(this.googleDir, person.id);
    } catch (error) {
      throw new AgentError(reasonOf(error) ?? REASONS.store);
    }
    return { connection: record ? viewOf(record, this.now()) : null, usedBy };
  }

  async connect(person: Person): Promise<{ url: string }> {
    let begun: ConnectBegin;
    try {
      begun = beginConnect(await readClientConfig(this.googleDir));
    } catch (error) {
      throw new AgentError(reasonOf(error) ?? REASONS.config);
    }
    const now = this.now();
    for (const [state, entry] of this.pending)
      if (entry.expiresAt <= now || entry.person === person.id) this.pending.delete(state);
    this.pending.set(begun.state, { person: person.id, begun, expiresAt: now + CONSENT_TTL_MS });
    return { url: begun.url };
  }

  /** Whether a tunnel-host path is the redirect address of a consent page in flight. */
  isCallback(pathname: string): boolean {
    for (const entry of this.pending.values())
      if (new URL(entry.begun.config.redirectUri).pathname === pathname) return true;
    return false;
  }

  /** Google's answer, in the browser of `person` (their Access identity): a page saying what happened. */
  async finish(person: Person, url: URL): Promise<Response> {
    const states = url.searchParams.getAll("state");
    const entry = states.length === 1 ? this.pending.get(states[0]!) : undefined;
    if (!entry || entry.expiresAt <= this.now())
      return page(400, "Google wasn't connected", REASONS.state);
    if (entry.person !== person.id)
      return page(
        403,
        "Google wasn't connected",
        "This sign-in was started by someone else in the household.",
      );
    this.pending.delete(states[0]!);
    try {
      const record = await finishConnect(this.googleDir, person.id, entry.begun, url.href, {
        fetchImpl: this.fetch,
        now: this.now(),
      });
      return page(
        200,
        "Google is connected",
        `${record.email} is connected. You can close this tab and go back to Trustme.`,
      );
    } catch (error) {
      return page(400, "Google wasn't connected", reasonOf(error) ?? REASONS.unavailable);
    }
  }

  /** Forgets the person's Google account here, and asks Google to revoke it (forgotten here even when Google can't be reached). */
  async disconnect(person: Person): Promise<{ ok: true; revoked: boolean }> {
    try {
      const result = await disconnectGoogle(this.googleDir, person.id, { fetchImpl: this.fetch });
      return { ok: true, revoked: result === "revoked" };
    } catch (error) {
      if (!(error instanceof GoogleAuthError)) throw error;
      await removeTokenRecord(this.googleDir, person.id);
      return { ok: true, revoked: false };
    }
  }
}
