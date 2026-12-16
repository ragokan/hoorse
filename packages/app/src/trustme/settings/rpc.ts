// Trustme's Settings RPCs over the app's plugin RPC tunnel (as agents/rpc.ts): the daemon answers with the result under
// `payload`. The provider key is sent in the save request only: no reply is kept, read or logged with it.
import type { OpenCodeApi } from "../../core";
import {
  parseArchivedAgent,
  parseGoogleView,
  parseProviderView,
  type ArchivedAgentView,
  type GoogleView,
  type ProfileUpdate,
  type ProviderView,
} from "./types";

type Row = Record<string, unknown>;

const objectOf = (value: unknown): Row | undefined => (value && typeof value === "object" && !Array.isArray(value) ? (value as Row) : undefined);

function payloadOf(reply: unknown): unknown {
  const row = objectOf(reply);
  return row && "payload" in row ? row.payload : reply;
}

function call(api: OpenCodeApi, method: string, input: unknown, signal?: AbortSignal): Promise<unknown> {
  return api.rpc<unknown>(method, input, undefined, signal).then(payloadOf);
}

function listOf(reply: unknown, key: string): unknown[] {
  const rows = objectOf(reply)?.[key];
  if (!Array.isArray(rows)) throw new Error("The Trustme daemon returned an unexpected reply.");
  return rows;
}

export async function readProviders(api: OpenCodeApi, signal?: AbortSignal): Promise<ProviderView[]> {
  const rows = listOf(await call(api, "trustme.providers.list", {}, signal), "providers");
  return rows.map(parseProviderView).filter((row): row is ProviderView => row !== undefined);
}

/** Saves a key on the host; the reply's provider carries no key. */
export async function saveProviderKey(api: OpenCodeApi, id: string, apiKey: string): Promise<ProviderView> {
  const provider = parseProviderView(objectOf(await call(api, "trustme.provider.update", { id, apiKey }))?.provider);
  if (!provider) throw new Error("The Trustme daemon did not return the provider.");
  return provider;
}

export async function testProvider(api: OpenCodeApi, id: string): Promise<{ ok: boolean; error?: string }> {
  const row = objectOf(await call(api, "trustme.provider.test", { id })) ?? {};
  const error = typeof row.error === "string" && row.error !== "" ? row.error : undefined;
  return { ok: row.ok === true, ...(error ? { error } : {}) };
}

export async function readGoogle(api: OpenCodeApi, signal?: AbortSignal): Promise<GoogleView> {
  return parseGoogleView(await call(api, "trustme.google.list", {}, signal));
}

/** The consent address for the caller's own Google account; the daemon takes the answer back itself. */
export async function connectGoogle(api: OpenCodeApi): Promise<string> {
  const url = objectOf(await call(api, "trustme.google.connect", {}))?.url;
  if (typeof url !== "string" || !url.startsWith("https://")) throw new Error("The Trustme daemon did not return a Google sign-in address.");
  return url;
}

export async function disconnectGoogle(api: OpenCodeApi): Promise<void> {
  await call(api, "trustme.google.disconnect", {});
}

export async function readArchivedAgents(api: OpenCodeApi, signal?: AbortSignal): Promise<ArchivedAgentView[]> {
  const rows = listOf(await call(api, "trustme.agents.archived", {}, signal), "agents");
  return rows.map(parseArchivedAgent).filter((row): row is ArchivedAgentView => row !== undefined);
}

/** Restores an archived agent (track B's `trustme.agent.archive`, owner only). */
export async function restoreAgent(api: OpenCodeApi, directory: string): Promise<void> {
  await call(api, "trustme.agent.archive", { directory, archived: false });
}

export async function updateProfile(api: OpenCodeApi, update: ProfileUpdate): Promise<void> {
  await call(api, "trustme.people.update", update);
}