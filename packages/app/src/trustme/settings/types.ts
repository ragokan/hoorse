// Trustme's Settings as the daemon's RPCs return them (the Settings brief; the daemon's replies are proposed in the
// track report). Each parser copies only the fields the screens show, so a reply that carries more (a provider's key,
// a Google token) never reaches the UI model: the keys are write-only.

/** A provider the instance can call with a key, as Settings lists it. Its key is never sent back. */
export interface ProviderView {
  /** The provider's id in the instance (`google`, `aigateway`). */
  id: string;
  /** Ready to use: its key is saved on the host (the key itself is not sent), or, needing none, the host has its address. */
  configured: boolean;
  /** The household sets a key for it; the AI Gateway (image generation) holds its own provider keys and needs none. */
  needsKey: boolean;
  /** Its test makes a real, billed call (an image): the UI asks first. */
  costsMoney: boolean;
  lastTest?: { ok: boolean; at: number; error?: string };
}

export type GoogleService = "gmail" | "calendar";

/** The signed-in person's own Google account. */
export interface GoogleConnectionView {
  email: string;
  services: GoogleService[];
  connectedAt: number;
  /** Google stopped trusting the sign-in (expired or revoked): the person signs in again. */
  status: "connected" | "needs_reconnect";
}

/** An agent that may use the Google account, and which services it may use. */
export interface AgentGoogleUse {
  directory: string;
  name: string;
  gmail: boolean;
  calendar: boolean;
}

export interface GoogleView {
  connection: GoogleConnectionView | null;
  /** The agents the caller can see that have Gmail or Calendar switched on. */
  usedBy: AgentGoogleUse[];
}

/** An archived agent the caller owns (nobody else's archived agents are listed). */
export interface ArchivedAgentView {
  directory: string;
  name: string;
  icon?: { override?: string; color?: string };
  archivedAt: number;
}

/** What Profile saves: the name, and a picture as a data URI (null removes it). */
export interface ProfileUpdate {
  name?: string;
  avatar?: string | null;
}

type Row = Record<string, unknown>;

const asRow = (value: unknown): Row | undefined => (value && typeof value === "object" && !Array.isArray(value) ? (value as Row) : undefined);
const text = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);
const finite = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);

/** One provider row, or undefined when its id is missing. */
export function parseProviderView(value: unknown): ProviderView | undefined {
  const row = asRow(value);
  const id = text(row?.id);
  if (!row || !id) return undefined;
  const lastTest = asRow(row.lastTest);
  const at = finite(lastTest?.at);
  const error = text(lastTest?.error);
  return {
    id,
    configured: row.configured === true,
    // A daemon that doesn't say asks for a key, as every provider did.
    needsKey: row.needsKey !== false,
    costsMoney: row.costsMoney === true,
    ...(lastTest && at !== undefined ? { lastTest: { ok: lastTest.ok === true, at, ...(error ? { error } : {}) } } : {}),
  };
}

const SERVICES: readonly GoogleService[] = ["gmail", "calendar"];

function parseConnection(value: unknown): GoogleConnectionView | null {
  const row = asRow(value);
  const email = text(row?.email);
  if (!row || !email) return null;
  const services = Array.isArray(row.services) ? row.services.filter((s): s is GoogleService => SERVICES.includes(s as GoogleService)) : [];
  return {
    email,
    services,
    connectedAt: finite(row.connectedAt) ?? 0,
    status: row.status === "needs_reconnect" ? "needs_reconnect" : "connected",
  };
}

function parseUse(value: unknown): AgentGoogleUse | undefined {
  const row = asRow(value);
  const directory = text(row?.directory);
  if (!row || !directory) return undefined;
  return { directory, name: text(row.name) ?? directory, gmail: row.gmail === true, calendar: row.calendar === true };
}

/** `trustme.google.list`'s reply (the connection and the agents that use it). */
export function parseGoogleView(value: unknown): GoogleView {
  const row = asRow(value) ?? {};
  const usedBy = Array.isArray(row.usedBy) ? row.usedBy.map(parseUse).filter((use): use is AgentGoogleUse => use !== undefined) : [];
  return { connection: parseConnection(row.connection), usedBy };
}

/** One archived agent, or undefined when its folder is missing. */
export function parseArchivedAgent(value: unknown): ArchivedAgentView | undefined {
  const row = asRow(value);
  const directory = text(row?.directory);
  if (!row || !directory) return undefined;
  const icon = asRow(row.icon);
  const override = text(icon?.override);
  const color = text(icon?.color);
  const iconValue = override || color ? { ...(override ? { override } : {}), ...(color ? { color } : {}) } : undefined;
  return {
    directory,
    name: text(row.name) ?? directory,
    ...(iconValue ? { icon: iconValue } : {}),
    archivedAt: finite(row.archivedAt) ?? 0,
  };
}