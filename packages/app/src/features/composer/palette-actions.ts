// The Command Center rows a composer offers for its Agent controls: Model, Thinking and Mode for
// the open session or the new-session launcher, with their icons (the provider's mark, brain for thinking,
// shield for the mode), registered with the palette's source hook in palette/state.ts. The choice groups and
// their ranking are the palette's (logic/feature-contributions.ts); this file only reads a
// composer's controls model into them.
import { isSelectableModel } from "../../core";
import {
  AGENT_CONTROL_GROUPS,
  buildChoiceContributions,
  modelChoicePath,
  type CommandCenterChoiceGroup,
} from "../palette/logic/feature-contributions";
import type { CommandCenterContribution } from "../palette/logic/contributions";
import { useCommandCenterActions } from "../palette/state";
import {
  agentModeIcon,
  effortOptions,
  modelProviderBrand,
  permissionModes,
  resolveEffort,
} from "./logic/agent-controls";
import type { AgentControlsModel } from "./ui/agent-controls";

/** The Model/Thinking/Mode contributions for `model` on `serverId` (ownerKey scopes the test ids). */
export function agentControlContributions(
  model: AgentControlsModel,
  input: { serverId: string; ownerKey: string },
): CommandCenterContribution[] {
  const selected = model.selectedModel();
  const models = model.models();
  const current = models.find(
    (candidate) => selected && candidate.providerID === selected.providerID && candidate.id === selected.id,
  );
  const thinking = current ? effortOptions(current) : [];
  const effort = resolveEffort(current, selected?.variant);
  const permissionId = model.permission().id;
  const groups: CommandCenterChoiceGroup[] = [
    {
      ...AGENT_CONTROL_GROUPS.models,
      choices: models.filter(isSelectableModel).map((candidate) => ({
        id: `${candidate.providerID}:${candidate.id}`,
        path: modelChoicePath(candidate.name),
        keywords: [candidate.id, candidate.providerID],
        icon: { name: modelProviderBrand(candidate.providerID) },
        selected: candidate.providerID === current?.providerID && candidate.id === current?.id,
        testId: `command-center-model-${input.serverId}:${candidate.providerID}:${candidate.id}`,
        select: () =>
          model.selectModel(
            selected && selected.providerID === candidate.providerID && selected.id === candidate.id
              ? selected
              : { providerID: candidate.providerID, id: candidate.id },
          ),
      })),
    },
    {
      ...AGENT_CONTROL_GROUPS.thinking,
      choices: thinking.map((option) => ({
        id: option.id,
        path: [option.label],
        icon: { name: "brain" as const },
        selected: option.id === effort,
        testId: `command-center-thinking-${input.serverId}:${input.ownerKey}:${option.id}`,
        select: () => model.selectEffort(option.id),
      })),
    },
    {
      ...AGENT_CONTROL_GROUPS.modes,
      choices: permissionModes.map((option) => ({
        id: option.id,
        path: [option.label],
        icon: { name: agentModeIcon(option.id) },
        selected: option.id === permissionId,
        testId: `command-center-mode-${input.serverId}:${input.ownerKey}:${option.id}`,
        select: () => model.selectMode(option.id),
      })),
    },
  ];
  return buildChoiceContributions(groups);
}

/**
 * Registers `model`'s agent-control rows with the Command Center while `enabled()` holds (the
 * source's `useAgentControlCommandCenterActions`): a session composer while its pane is focused,
 * the launcher while focused and connected. While the catalog is still loading the source counts
 * as loading, so the palette's selection keeps following its first result.
 */
export function useAgentControlPalette(input: {
  model: AgentControlsModel;
  serverId: string;
  ownerKey: string;
  sourceId: string;
  enabled: () => boolean;
}): void {
  useCommandCenterActions({
    sourceId: input.sourceId,
    enabled: input.enabled,
    loading: () => input.model.loading(),
    actions: () => agentControlContributions(input.model, input),
  });
}