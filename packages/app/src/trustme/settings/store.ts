// Per-host Trustme Settings: the providers (keys are never read back), the caller's Google account and the archived
// agents the caller owns. Each read is retained while a Settings page shows it; archive and restore refresh the agents.
import type { HostStore } from "../../core";
import { ExtResource, HostResources, perHost } from "../../core/ext";
import { archiveAgent } from "../agents/settings/rpc";
import { AGENTS_CHANGED_EVENT, trustmeAgents } from "../agents/store";
import { trustmePeople } from "../people/store";
import {
  connectGoogle,
  disconnectGoogle,
  readArchivedAgents,
  readGoogle,
  readProviders,
  saveProviderKey,
  testProvider,
  updateProfile,
} from "./rpc";
import type { ArchivedAgentView, GoogleView, ProfileUpdate, ProviderView } from "@hoorse/protocol/trustme/views";

/** A key replaces the provider's row; the row has no key in it. */
function withProvider(list: readonly ProviderView[] | undefined, provider: ProviderView): ProviderView[] {
  const rows = list ?? [];
  return rows.some((row) => row.id === provider.id) ? rows.map((row) => (row.id === provider.id ? provider : row)) : [...rows, provider];
}

export class TrustmeSettingsStore {
  readonly providers: ExtResource<ProviderView[]>;
  readonly google: ExtResource<GoogleView>;
  readonly archived: ExtResource<ArchivedAgentView[]>;
  private readonly accounts: HostResources;
  private readonly agentsBinding: HostResources;

  constructor(readonly host: HostStore) {
    this.providers = new ExtResource<ProviderView[]>("trustme-providers", (signal) => readProviders(host.api, signal));
    this.google = new ExtResource<GoogleView>("trustme-google", (signal) => readGoogle(host.api, signal));
    this.archived = new ExtResource<ArchivedAgentView[]>("trustme-archived", (signal) => readArchivedAgents(host.api, signal));
    this.accounts = new HostResources(host, [this.providers, this.google]);
    this.agentsBinding = new HostResources(host, [this.archived], { events: new Set([AGENTS_CHANGED_EVENT]) });
  }

  retain(): () => void {
    const release = [this.accounts.retain(), this.agentsBinding.retain()];
    return () => release.forEach((dispose) => dispose());
  }

  /** Saves a key (write-only): the provider's row comes back without it. */
  async saveKey(id: string, apiKey: string): Promise<void> {
    const provider = await saveProviderKey(this.host.api, id, apiKey);
    this.providers.patch((list) => withProvider(list, provider));
  }

  /** Runs the provider's test and returns what it said; the row keeps its last result. */
  async test(id: string): Promise<{ ok: boolean; error?: string }> {
    const result = await testProvider(this.host.api, id);
    await this.providers.refresh();
    return result;
  }

  connectGoogle(): Promise<string> {
    return connectGoogle(this.host.api);
  }

  async disconnectGoogle(): Promise<void> {
    await disconnectGoogle(this.host.api);
    await this.google.refresh();
  }

  /** Restores one of the caller's archived agents; the agents list catches up too. */
  async restore(directory: string): Promise<void> {
    await archiveAgent(this.host.api, directory, false);
    this.archived.patch((list) => (list ?? []).filter((agent) => agent.directory !== directory));
    await trustmeAgents(this.host).refresh();
  }

  /** Saves the caller's name or picture, then re-reads the people list (the sidebar's footer shows it). */
  async saveProfile(update: ProfileUpdate): Promise<void> {
    await updateProfile(this.host.api, update);
    await trustmePeople(this.host).refresh();
  }
}

/** One store per host store. */
export const trustmeSettings = perHost((host: HostStore) => new TrustmeSettingsStore(host));