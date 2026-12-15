// The app's own slash commands.
type ClientSlashCommandKind =
  | "side-question"
  | "side-chat"
  | "compact-session"
  | "archive-agent"
  | "replace-agent-with-draft"
  | "subscription-account";

export interface ClientSlashCommand {
  name: string;
  aliases: readonly string[];
  description: string;
  autocompleteDescription: string;
  argumentHint: string;
  /** The command does nothing without an argument, so a bare one shows its usage instead. */
  requiresArgument?: true;
  kind: ClientSlashCommandKind;
  execution: "immediate" | "insert";
}

export interface ResolvedClientSlashCommand extends ClientSlashCommand {
  argumentsText: string;
}

export const CLIENT_SLASH_COMMANDS: readonly ClientSlashCommand[] = [
  {
    name: "btw",
    aliases: [],
    description: "Ask a temporary side question",
    autocompleteDescription: "Ask a temporary side question",
    argumentHint: "<question>",
    requiresArgument: true,
    kind: "side-question",
    execution: "insert",
  },
  {
    name: "side",
    aliases: [],
    description: "Open a fork in a Side chat",
    autocompleteDescription: "Open a fork in a Side chat",
    argumentHint: "",
    kind: "side-chat",
    execution: "insert",
  },
  {
    name: "account",
    aliases: [],
    description: "Explain account selection for this agent",
    autocompleteDescription: "Explain account selection for this agent",
    argumentHint: "",
    kind: "subscription-account",
    execution: "insert",
  },
  {
    name: "exit",
    aliases: ["quit", "q"],
    description: "Archive the current agent",
    autocompleteDescription: "Archive the current agent",
    argumentHint: "",
    kind: "archive-agent",
    execution: "immediate",
  },
  {
    name: "clear",
    aliases: ["new"],
    description: "Archive this agent and start a fresh draft",
    autocompleteDescription: "Archive this agent and start a fresh draft",
    argumentHint: "",
    kind: "replace-agent-with-draft",
    execution: "immediate",
  },
  {
    name: "compact",
    aliases: [],
    description: "Compact the session's context",
    autocompleteDescription: "Compact the session's context",
    argumentHint: "",
    kind: "compact-session",
    execution: "immediate",
  },
];

const COMMAND_BY_NAME = new Map<string, ClientSlashCommand>();
for (const command of CLIENT_SLASH_COMMANDS) {
  COMMAND_BY_NAME.set(command.name, command);
  for (const alias of command.aliases) COMMAND_BY_NAME.set(alias, command);
}

/** Every name and alias a client command owns: a native command with one of them is hidden. */
export const CLIENT_COMMAND_NAMES: ReadonlySet<string> = new Set(COMMAND_BY_NAME.keys());

export function slashCommandUsage(command: ClientSlashCommand): string {
  return `Use /${command.name} ${command.argumentHint}`;
}

/** The client command a submitted text runs, or null when it is a prompt or a native command. */
export function resolveClientSlashCommand(input: { text: string; hasAttachments: boolean }): ResolvedClientSlashCommand | null {
  const match = /^\/([^\s]+)(?:\s+([\s\S]*))?$/.exec(input.text.trim());
  if (!match) return null;
  const command = COMMAND_BY_NAME.get(match[1]!);
  if (!command) return null;
  const argumentsText = match[2] ?? "";
  if (command.kind === "side-question" || command.kind === "side-chat") return { ...command, argumentsText };
  if (command.kind === "subscription-account") {
    if (input.hasAttachments) return null;
    return { ...command, execution: "immediate", argumentsText };
  }
  if (input.hasAttachments || argumentsText) return null;
  return { ...command, argumentsText };
}

/**
 * executeClientCommandSelection: choosing a client command in the slash list (which opens only at the start) runs an
 * immediate one (true: nothing is inserted); a bare argument command reports its usage, then inserts.
 */
export function executeClientCommandSelection(input: {
  id: string;
  text: string;
  onClientCommand?: (command: ClientSlashCommand | ResolvedClientSlashCommand) => void;
  canExecute: boolean;
}): boolean {
  if (!input.onClientCommand) return false;
  const command = CLIENT_SLASH_COMMANDS.find((entry) => entry.name === input.id);
  if (!command) return false;
  if (command.requiresArgument && input.text.trim() === `/${command.name}`) input.onClientCommand({ ...command, argumentsText: "" });
  if (command.execution !== "immediate" || !input.canExecute) return false;
  input.onClientCommand(command);
  return true;
}

/** selectClientAccount: every provider explains why there is nothing to pick here. */
export function accountSelectionError(providerID: string | undefined): Error {
  if (providerID === "claude-agent")
    return new Error("Claude accounts are managed by cc-proxy on this host. Open Subscriptions to view the pool.");
  return new Error("Account selection is not available for this provider.");
}

/** executeClientSlashCommand: validates, clears the draft where the source does, runs the command. */
export async function executeClientSlashCommand(
  command: ClientSlashCommand | ResolvedClientSlashCommand,
  api: {
    hasAttachments: boolean;
    clear(): void;
    ask(question: string): void | Promise<void>;
    fork(): Promise<unknown>;
    compact(): Promise<unknown>;
    selectAccount(argument: string): Promise<unknown>;
    archive(replaceWithDraft: boolean): Promise<unknown>;
  },
): Promise<void> {
  const argumentsText = "argumentsText" in command ? command.argumentsText : "";
  if (command.kind === "side-question" || command.kind === "side-chat") {
    if (api.hasAttachments) throw new Error("Side commands do not accept attachments");
    if (command.kind === "side-question") {
      const question = argumentsText.trim();
      if (!question) throw new Error(slashCommandUsage(command));
      await api.ask(question);
    } else {
      if (argumentsText.trim()) throw new Error("Side chat takes no arguments; use /side");
      await api.fork();
    }
    api.clear();
    return;
  }
  if (command.kind === "subscription-account") {
    api.clear();
    await api.selectAccount(argumentsText);
    return;
  }
  if (command.kind === "compact-session") {
    // The draft stays until OpenCode accepts the compaction, so a refusal leaves it to retry.
    await api.compact();
    api.clear();
    return;
  }
  // The lifecycle commands clear their draft before asking about archive effects.
  api.clear();
  await api.archive(command.kind === "replace-agent-with-draft");
}
