// Trustme's Settings calls. The provider key is sent in the save request only: no reply is kept, read or logged with it.
import type { ArchivedAgentView, GoogleView, ProfileUpdate, ProviderView } from "@hoorse/protocol/trustme/views";
import type { OpenCodeApi } from "../../core";
import { rowsOf, trustmeRpc } from "../rpc";
import { parseArchivedAgent, parseGoogleView, parseProviderView } from "./types";

export async function readProviders(api: OpenCodeApi, signal?: AbortSignal): Promise<ProviderView[]> {
  return rowsOf(await trustmeRpc(api, "trustme.providers.list", {}, signal), "providers", parseProviderView);
}

/** Saves a key on the host; the reply's provider carries no key. */
export async function saveProviderKey(api: OpenCodeApi, id: string, apiKey: string): Promise<ProviderView> {
  const provider = parseProviderView((await trustmeRpc(api, "trustme.provider.update", { id, apiKey })).provider);
  if (!provider) throw new Error("The Trustme daemon did not return the provider.");
  return provider;
}

export async function testProvider(api: OpenCodeApi, id: string): Promise<{ ok: boolean; error?: string }> {
  const { ok, error } = await trustmeRpc(api, "trustme.provider.test", { id });
  return { ok: ok === true, ...(typeof error === "string" && error !== "" ? { error } : {}) };
}

export async function readGoogle(api: OpenCodeApi, signal?: AbortSignal): Promise<GoogleView> {
  return parseGoogleView(await trustmeRpc(api, "trustme.google.list", {}, signal));
}

/** The consent address for the caller's own Google account; the daemon takes the answer back itself. */
export async function connectGoogle(api: OpenCodeApi): Promise<string> {
  const { url } = await trustmeRpc(api, "trustme.google.connect", {});
  if (typeof url !== "string" || !url.startsWith("https://")) throw new Error("The Trustme daemon did not return a Google sign-in address.");
  return url;
}

export async function disconnectGoogle(api: OpenCodeApi): Promise<void> {
  await trustmeRpc(api, "trustme.google.disconnect", {});
}

export async function readArchivedAgents(api: OpenCodeApi, signal?: AbortSignal): Promise<ArchivedAgentView[]> {
  return rowsOf(await trustmeRpc(api, "trustme.agents.archived", {}, signal), "agents", parseArchivedAgent);
}

export async function updateProfile(api: OpenCodeApi, update: ProfileUpdate): Promise<void> {
  await trustmeRpc(api, "trustme.people.update", update);
}
