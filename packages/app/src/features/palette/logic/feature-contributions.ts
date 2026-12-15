// Contributions other features register while their surface is live: agent controls (the composer), and
// the two rewind rows the palette lists itself (rewind.ts). The composer resolves the model, thinking and
// mode choices; `latestRewindTarget` and the confirmation are the Core's.
import type { CommandCenterContribution, CommandCenterIcon } from "./contributions";

// ── Agent controls ──────────────────────────────────────────────────────────────────────────────

export interface CommandCenterChoice {
  id: string;
  path: readonly string[];
  keywords?: readonly string[];
  icon?: CommandCenterIcon;
  selected: boolean;
  testId?: string;
  select(): void | Promise<void>;
}

export interface CommandCenterChoiceGroup {
  id: string;
  rank: number;
  label: string;
  keywords: readonly string[];
  choices: readonly CommandCenterChoice[];
}

/** The source's three agent-control groups, in its ranks and copy. */
export const AGENT_CONTROL_GROUPS = {
  models: { id: "models", rank: 1, label: "Model", keywords: ["switch model change model set model select model"] },
  thinking: { id: "thinking", rank: 1.1, label: "Thinking", keywords: ["reasoning effort thinking think"] },
  modes: { id: "modes", rank: 1.2, label: "Mode", keywords: ["access permission approval mode"] },
} as const;

/** Model rows: `["OpenCode", model.name]` under "Model" (agent-control-contributions.ts). */
export function modelChoicePath(name: string): readonly string[] {
  return ["OpenCode", name];
}

export function buildChoiceContributions(groups: readonly CommandCenterChoiceGroup[]): CommandCenterContribution[] {
  const contributions: CommandCenterContribution[] = [];
  for (const group of groups) {
    for (const [rank, choice] of group.choices.entries()) {
      contributions.push({
        id: `${group.id}:${choice.id}`,
        group: group.id,
        groupRank: group.rank,
        rank,
        keywords: [...group.keywords, ...(choice.keywords ?? [])],
        visibility: "query",
        run: () => {
          if (!choice.selected) return choice.select();
        },
        presentation: {
          kind: "choice",
          path: [group.label, ...choice.path],
          icon: choice.icon,
          selected: choice.selected,
          testId: choice.testId,
        },
      });
    }
  }
  return contributions;
}

// ── Rewind ──────────────────────────────────────────────────────────────────────────────────────

/** "Rewind latest turn" and "Rewind latest turn and files" for `target` (none without one). */
export function buildRewindContributions(
  target: string | undefined,
  run: (messageID: string, files: boolean) => void,
): CommandCenterContribution[] {
  if (!target) return [];
  return [false, true].map((files, rank) => ({
    id: files ? "rewind:latest:files" : "rewind:latest",
    group: "rewind",
    groupRank: 1.5,
    rank,
    keywords: ["rewind last turn", "rewind conversation"],
    visibility: "query" as const,
    presentation: {
      kind: "action" as const,
      title: files ? "Rewind latest turn and files" : "Rewind latest turn",
      subtitle: "This action cannot be undone",
      icon: { name: "undo-2" as const },
    },
    run: () => run(target, files),
  }));
}
