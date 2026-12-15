// A folder's agents, models, providers and default model (the new-session and composer
// pickers' data), read through the opencode-improved catalog RPCs. Refreshed on
// `agent/model/provider.updated`.
import { batch, signal, type Accessor } from "nsh";
import { errorMessage, isFolderMissingError, type OpenCodeApi } from "../api";
import type { Agent, CatalogModel, ModelRef, Provider } from "../types";
import { groupModels, selectableModels, visibleAgents, type ModelGroup } from "../model/catalog";

export type CatalogState = "idle" | "loading" | "ready" | "error";

export class FolderCatalog {
  private readonly agentsSignal = signal<readonly Agent[] | undefined>(undefined);
  private readonly modelsSignal = signal<readonly CatalogModel[] | undefined>(undefined);
  private readonly providersSignal = signal<readonly Provider[] | undefined>(undefined);
  private readonly defaultSignal = signal<ModelRef | null | undefined>(undefined);
  private readonly stateSignal = signal<CatalogState>("idle");
  private readonly errorSignal = signal<string | null>(null);
  private readonly missingSignal = signal(false);
  private readonly verifiedSignal = signal<number | null>(null);
  private seq = 0;
  private refreshing?: Promise<void>;

  constructor(
    private readonly api: OpenCodeApi,
    readonly directory: string,
  ) {}

  readonly state: Accessor<CatalogState> = () => this.stateSignal();
  readonly error: Accessor<string | null> = () => this.errorSignal();
  readonly missing: Accessor<boolean> = () => this.missingSignal();
  /** When the models were last read (the form's verification, for a Create that skips its re-read). */
  readonly modelsVerifiedAt: Accessor<number | null> = () => this.verifiedSignal();
  /** Every agent (`undefined` until read). */
  readonly agents: Accessor<readonly Agent[] | undefined> = () => this.agentsSignal();
  /** Agents a picker offers (not hidden, not subagent-only). */
  readonly visibleAgents: Accessor<Agent[]> = () => visibleAgents(this.agentsSignal() ?? []);
  readonly models: Accessor<readonly CatalogModel[] | undefined> = () => this.modelsSignal();
  readonly selectableModels: Accessor<CatalogModel[]> = () => selectableModels(this.modelsSignal() ?? []);
  /** The model picker's provider groups. */
  readonly modelGroups: Accessor<ModelGroup[]> = () =>
    groupModels(this.modelsSignal() ?? [], this.providersSignal() ?? []);
  readonly providers: Accessor<readonly Provider[] | undefined> = () => this.providersSignal();
  /** The folder's default model: `undefined` until read, `null` when it has none. */
  readonly defaultModel: Accessor<ModelRef | null | undefined> = () => this.defaultSignal();

  model(ref: Pick<ModelRef, "providerID" | "id">): CatalogModel | undefined {
    return this.modelsSignal()?.find((model) => model.providerID === ref.providerID && model.id === ref.id);
  }

  refreshIfStale(maxAgeMs: number): Promise<void> {
    const verifiedAt = this.modelsVerifiedAt();
    return this.refreshing ??
      (verifiedAt !== null && Date.now() - verifiedAt < maxAgeMs ? Promise.resolve() : this.refresh());
  }

  /** Share the opening refresh with Create even if a previous Agent list is cached. */
  ensureAgents(): Promise<void> | undefined {
    return this.refreshing ?? (this.agents() === undefined ? this.refresh() : undefined);
  }

  pendingRefresh(): Promise<void> | undefined {
    return this.refreshing;
  }

  refresh(): Promise<void> {
    const request = this.read();
    this.refreshing = request;
    const clear = () => {
      if (this.refreshing === request) this.refreshing = undefined;
    };
    void request.then(clear, clear);
    return request;
  }

  private async read(): Promise<void> {
    const seq = ++this.seq;
    if (this.stateSignal() !== "ready") this.stateSignal.set("loading");
    const [agents, models, providers, defaultModel] = await Promise.allSettled([
      this.api.agents(this.directory),
      this.api.models(this.directory),
      this.api.providers(this.directory),
      this.api.defaultModel(this.directory),
    ]);
    if (seq !== this.seq) return;
    batch(() => {
      if (agents.status === "fulfilled") this.agentsSignal.set(agents.value ?? []);
      if (models.status === "fulfilled") {
        this.modelsSignal.set(models.value ?? []);
        this.verifiedSignal.set(Date.now());
      }
      if (providers.status === "fulfilled") this.providersSignal.set(providers.value ?? []);
      if (defaultModel.status === "fulfilled") this.defaultSignal.set(defaultModel.value ?? null);
      const failures = [agents, models, providers, defaultModel].filter((result) => result.status === "rejected");
      this.errorSignal.set(failures[0] ? errorMessage(failures[0].reason) : null);
      this.missingSignal.set(failures.some((failed) => isFolderMissingError(failed.reason)));
      this.stateSignal.set(agents.status === "rejected" && models.status === "rejected" ? "error" : "ready");
    });
  }
}