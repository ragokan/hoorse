// The one question an archive asks before it archives anything.
import type { ConfirmDialogInput } from "../../../ui";

export interface ArchiveQuestionFacts {
  /** How many agents the user chose. */
  agents: number;
  /** Names the title: the agent, or the workspace when the user chose a workspace. */
  name: string | null;
  /** Agents that archive with the chosen ones, Side chats not counted. */
  subagents: number;
  /** Agents among all of the above, and any Side chat, that are running: archiving stops them. */
  running: number;
}

export interface InspectedSession {
  session: { id: string; title?: string; metadata?: Record<string, unknown> };
  running?: boolean;
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

function describeTitle(facts: ArchiveQuestionFacts): string {
  if (facts.agents > 1) return `Archive ${facts.agents} agents?`;
  return facts.name ? `Archive "${facts.name}"?` : "Archive this agent?";
}

function describeEffects(facts: ArchiveQuestionFacts): string {
  const sentences: string[] = [];
  if (facts.subagents > 0) {
    const lead = facts.agents > 1 ? "They also archive their" : "It also archives its";
    sentences.push(`${lead} ${plural(facts.subagents, "subagent", "subagents")}.`);
  }
  if (facts.running > 0) {
    const onlyAgent = facts.agents === 1 && facts.subagents === 0;
    sentences.push(
      onlyAgent
        ? "It is still running and will be stopped."
        : `${plural(facts.running, "agent is", "agents are")} still running and will be stopped.`,
    );
  }
  return sentences.join(" ");
}

/** The question, or null when there is nothing to say: no agent running and no subagent going with it. */
export function buildArchiveQuestion(facts: ArchiveQuestionFacts): ConfirmDialogInput | null {
  if (facts.running === 0 && facts.subagents === 0) return null;
  return {
    title: describeTitle(facts),
    message: describeEffects(facts),
    confirmLabel: "Archive",
    cancelLabel: "Cancel",
    destructive: true,
  };
}

/** The inspection an archive question is built from (ArchiveCheck["inspection"]). */
export interface ArchiveInspectionLike {
  sessions?: InspectedSession[];
  scope?: string;
  recovery?: { available?: boolean; pendingInputUnknownSessionIDs?: readonly string[] } | null;
}

/**
 * buildLocalArchiveQuestion (archive/question.ts): the explicit local-only warning a missing-folder
 * archive always asks, folders kept, running local work stopped, unchecked pending input named.
 */
export function buildLocalArchiveQuestion(inspection: ArchiveInspectionLike): ConfirmDialogInput {
  const running = (inspection.sessions ?? []).some((session) => session.running);
  const message = [
    "Only local chats will be archived. Folders will be kept.",
    running ? "Local running work will be stopped." : "",
    inspection.recovery?.pendingInputUnknownSessionIDs?.length
      ? "Pending input in missing folders could not be checked."
      : "",
  ]
    .filter(Boolean)
    .join(" ");
  return {
    title: "Archive local chats only?",
    message,
    confirmLabel: "Archive local chats",
    cancelLabel: "Cancel",
    destructive: true,
  };
}

/** clientArchiveQuestion: a local-scope inspection asks the local question; any other asks by its facts. */
export function inspectionArchiveQuestion(
  roots: readonly string[],
  inspection: ArchiveInspectionLike | undefined,
): ConfirmDialogInput | null {
  if (!inspection) return null;
  if (inspection.scope === "local") return buildLocalArchiveQuestion(inspection);
  return buildArchiveQuestion(archiveSessionFacts(roots, inspection.sessions ?? []));
}
function sideChatsOf(session: InspectedSession["session"]): string[] {
  const annotation = session.metadata?.["opencode-improved"] as { v?: unknown; sessionID?: unknown; sideChats?: unknown } | undefined;
  if (!annotation || annotation.v !== 1 || annotation.sessionID !== session.id || !Array.isArray(annotation.sideChats)) return [];
  return annotation.sideChats.filter((id): id is string => typeof id === "string");
}

/** Counts each affected session once. Call only with inspections from the same host. */
export function archiveSessionFacts(roots: readonly string[], sessions: readonly InspectedSession[]): ArchiveQuestionFacts {
  const selected = new Set(roots);
  const ids = new Set<string>();
  const running = new Set<string>();
  const sideChats = new Set<string>();
  for (const item of sessions) {
    const { session } = item;
    ids.add(session.id);
    if (item.running) running.add(session.id);
    for (const id of sideChatsOf(session)) sideChats.add(id);
  }
  return {
    agents: roots.length,
    name: sessions.find(({ session }) => session.id === roots[0])?.session.title ?? null,
    running: running.size,
    subagents: [...ids].filter((id) => !selected.has(id) && !sideChats.has(id)).length,
  };
}
