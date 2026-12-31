// Trustme's Settings as the daemon's RPCs return them. Each parser copies only the fields the screens show, so a reply that
// carries more (a provider's key, a Google token) never reaches the UI model: the keys are write-only.
import { isRecord } from "@hoorse/protocol/guards";
import type { AgentGoogleUse, ArchivedAgentView, GoogleConnectionView, GoogleView, ProviderView } from "@hoorse/protocol/trustme/views";

const asRow = (value: unknown) => (isRecord(value) ? value : undefined);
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

function parseConnection(value: unknown): GoogleConnectionView | null {
  const row = asRow(value);
  const email = text(row?.email);
  if (!row || !email) return null;
  const services = Array.isArray(row.services) ? row.services.filter((service) => service === "gmail" || service === "calendar") : [];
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