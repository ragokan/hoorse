// The composer's model / thinking / mode logic, with the thinking labels, the hints, the icons and the model
// providers' brand marks.
import type { Agent, CatalogModel, ModelRef, PermissionRule } from "../../../core";
import { modelKey } from "../../../core";
import type { IconName } from "../../../ui";

export type PermissionRuleset = PermissionRule[];

export const DEFAULT_PERMISSION_RULES: PermissionRuleset = [{ action: "*", resource: "*", effect: "allow" }];

export interface PermissionPreset {
  id: string;
  label: string;
  /** What the mode's rules do, in one short line under the label. */
  description: string;
  rules: PermissionRuleset;
}

/** The mode picker's choices, in order. */
export const permissionModes: readonly PermissionPreset[] = [
  { id: "ask", label: "Ask", description: "Asks before acting", rules: [{ action: "*", resource: "*", effect: "ask" }] },
  { id: "allow", label: "Full access", description: "Runs anything without asking", rules: DEFAULT_PERMISSION_RULES },
];

export function isPrimaryComposerAgent(agent: Pick<Agent, "hidden" | "mode">) {
  return !agent.hidden && agent.mode !== "subagent";
}

export function resolveComposerAgent<A extends Pick<Agent, "id" | "hidden" | "mode">>(
  catalog: readonly A[] | undefined,
  agentID?: string,
) {
  return catalog?.find((agent) => (agentID ? agent.id === agentID : isPrimaryComposerAgent(agent)));
}

// ---- a pick this composer sent, still in flight ----

export interface SessionSelectionState {
  agent?: string;
  model?: ModelRef;
}

/** A pick this composer sent whose switch the session does not show yet. */
export type PendingSelection = Pick<SessionSelectionState, "agent" | "model">;

/**
 * The selection the composer shows. A pick still in flight wins over the session's, so an
 * external switch landing while it is sent does not flip the label back and forth; once it
 * settles the session's own selection is the truth.
 */
export function shownSelection(
  session: SessionSelectionState,
  pending: PendingSelection | undefined,
): SessionSelectionState {
  if (!pending) return session;
  return {
    ...session,
    ...(pending.agent !== undefined ? { agent: pending.agent } : {}),
    ...(pending.model ? { model: pending.model } : {}),
  };
}

/** Whether the session already shows everything a pending pick asked for. */
export function pendingSelectionSettled(
  session: SessionSelectionState,
  pending: PendingSelection | undefined,
): boolean {
  if (!pending) return true;
  if (pending.agent !== undefined && pending.agent !== session.agent) return false;
  if (
    pending.model &&
    !(
      session.model &&
      modelKey(pending.model) === modelKey(session.model) &&
      pending.model.variant === session.model.variant
    )
  )
    return false;
  return true;
}

// ---- thinking ----

function sentenceCase(value: string): string {
  if (!value) return value;
  return value.charAt(0).toUpperCase() + value.slice(1).toLowerCase();
}

function splitCompactLabel(value: string, splitHyphen: boolean): string {
  const separatorPattern = splitHyphen ? /[_-]+/g : /_+/g;
  return value
    .replace(separatorPattern, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/\s+/g, " ")
    .trim();
}

export function formatThinkingOptionLabel(option: { id: string; label?: string | null }): string {
  const rawLabel = (option.label ?? option.id).trim();
  const compactLabel = rawLabel.replace(/[\s_-]+/g, "").toLowerCase();
  if (compactLabel === "xhigh" || compactLabel === "extrahigh") return "Extra high";
  return sentenceCase(splitCompactLabel(rawLabel, true));
}

export const effortLabel = (id: string) => formatThinkingOptionLabel({ id });

const DEFAULT_EFFORT = "high";
const levels = (model: Pick<CatalogModel, "variants"> | null | undefined) =>
  model?.variants.map((variant) => variant.id).filter((id) => id !== "default") ?? [];

/**
 * The thinking level a model runs with: the chosen one if the model offers it, else High, else its
 * first level. Null when it has none, so the control stays hidden.
 */
export function resolveEffort(model: Pick<CatalogModel, "variants"> | null | undefined, variant: string | undefined): string | null {
  const offered = levels(model);
  if (variant && offered.includes(variant)) return variant;
  if (offered.includes(DEFAULT_EFFORT)) return DEFAULT_EFFORT;
  return offered[0] ?? null;
}

/** The selection with its thinking level resolved, as it is shown and as a new session is created. */
export function resolveModelChoice<T extends ModelRef>(choice: T, models: readonly CatalogModel[]): T {
  const model = models.find((item) => modelKey(item) === modelKey(choice));
  if (!model) return choice;
  const { variant: _ignored, ...rest } = choice;
  const variant = resolveEffort(model, choice.variant);
  return (variant ? { ...rest, variant } : rest) as T;
}

// What a thinking level asks the model for, in one short line under its label: only how much
// thinking, by the level's own name. Unknown names get no line rather than a guessed one.
// High is what resolveEffort picks for an unset choice, so its line says default.
export function effortDescription(id: string): string | undefined {
  const compact = id.replace(/[\s_-]+/g, "").toLowerCase();
  if (compact === "none" || compact === "off") return "No thinking";
  if (compact === "minimal") return "Least thinking";
  if (compact === "low") return "Less thinking";
  if (compact === "medium") return "Balanced thinking";
  if (compact === "high") return "More thinking · default";
  if (compact === "xhigh" || compact === "extrahigh") return "Even more thinking";
  if (compact === "max") return "Most thinking";
  return undefined;
}

export function effortOptions(model: Pick<CatalogModel, "variants">) {
  return levels(model).map((id) => ({ id, label: effortLabel(id), description: effortDescription(id) }));
}

/** message-input.effort-cycle: the next level after the current one. */
export function nextEffort(model: CatalogModel, selected: ModelRef): ModelRef | null {
  const options = effortOptions(model);
  if (options.length < 2) return null;
  const current = options.findIndex((option) => option.id === resolveEffort(model, selected.variant));
  const next = options[(current + 1) % options.length]!;
  return { ...selected, variant: next.id };
}

// ---- mode ----

export function permissionMode(rules: PermissionRuleset | undefined) {
  if (!rules?.length || rules.every((rule) => rule.effect === "ask")) return { id: "ask", label: "Ask", description: permissionModes[0]!.description };
  const broad = rules.at(-1);
  if (broad?.action !== "*" || broad.resource !== "*") return { id: "custom", label: "Custom", description: "Your own rules decide" };
  if (broad.effect === "allow") return { id: "allow", label: "Full access", description: permissionModes[1]!.description };
  if (broad.effect === "ask") return { id: "ask", label: "Ask", description: permissionModes[0]!.description };
  return { id: "custom", label: "Custom", description: "Your own rules decide" };
}

/** Unset and empty rules, the old Automatic, resolve to Full access. */
export function resolvePermissions(rules: PermissionRuleset | undefined): PermissionRuleset {
  return rules?.length ? rules : DEFAULT_PERMISSION_RULES;
}

export function resolveNextAgentModeId(input: {
  modeOptions: readonly { id: string }[];
  selectedMode: string | null | undefined;
}): string | null {
  if (input.modeOptions.length < 2) return null;
  // A selection outside the list, such as Custom rules, moves to the first mode.
  const selectedIndex = input.modeOptions.findIndex((mode) => mode.id === input.selectedMode);
  const nextIndex = (selectedIndex + 1) % input.modeOptions.length;
  return input.modeOptions[nextIndex]?.id ?? null;
}

/** Returns the icon for an agent mode: "shield-off" for "allow", "shield" otherwise. */
export function agentModeIcon(modeId: string): IconName {
  return modeId === "allow" ? "shield-off" : "shield";
}

export type ExplainedAgentControl = "mode" | "model" | "thinking";

export function getAgentControlHint(selector: ExplainedAgentControl): string {
  switch (selector) {
    case "thinking":
      return "Thinking mode";
    case "model":
      return "Change model";
    case "mode":
      return "Change mode";
  }
}

// ---- the toolbar's selection ----

export function composerSelection(input: {
  agents: readonly Agent[];
  models: readonly CatalogModel[];
  agentID?: string;
  loading?: boolean;
  error?: unknown;
  model?: ModelRef | null;
  permissions?: PermissionRuleset;
}) {
  const model = input.models.find((item) => input.model && modelKey(item) === modelKey(input.model));
  const agent = resolveComposerAgent(input.agents, input.agentID);
  const permissions = [...(agent?.permissions ?? []), ...(input.permissions ?? [])];
  let modelLabel = model?.name ?? input.model?.id ?? "Select model";
  if (input.models.length === 0) {
    if (input.loading) modelLabel = "Loading...";
    else if (input.error !== undefined && input.error !== null) modelLabel = "Error";
  }
  const effort = resolveEffort(model, input.model?.variant);
  return {
    model,
    effort,
    thinkingLabel: effort ? effortLabel(effort) : null,
    modelLabel,
    permission: agent ? permissionMode(permissions.length ? permissions : DEFAULT_PERMISSION_RULES) : { id: "unknown", label: "Unknown" },
  };
}

// ---- the model picker ----

export type ModelProviderBrand = "claude" | "gateway" | "gemini" | "openai" | "opencode" | "opendesign";

const BRAND_BY_PROVIDER: ReadonlyMap<string, ModelProviderBrand> = new Map([
  ["claude-agent", "claude"],
  ["anthropic", "claude"],
  ["openai", "openai"],
  ["google", "gemini"],
  // OpenCode's free and Go providers share OpenCode's mark.
  ["opencode", "opencode"],
  ["opencode-go", "opencode"],
  // OpenDesign (open-design.ai), as in `opendesign/glm-5.4`.
  ["opendesign", "opendesign"],
  // The AI Gateway: `aigateway`, its ID since OpenCode renamed the provider. `gomodel` and `bifrost` are its old IDs:
  // other hosts, Trustme and old sessions (`bifrost/deepseek-v4.1-flash`) still carry them.
  ["aigateway", "gateway"],
  ["gomodel", "gateway"],
  ["bifrost", "gateway"],
]);

/** The display name OpenCode config gives the gateway provider. */
const GATEWAY_NAME = "AI Gateway";

/** The mark a provider's models show (an `Icon` name): by provider ID, or by display name where the caller has it. */
export function modelProviderBrand(providerID: string | undefined, providerName?: string): ModelProviderBrand {
  return (providerID && BRAND_BY_PROVIDER.get(providerID)) || (providerName === GATEWAY_NAME ? "gateway" : "opencode");
}
