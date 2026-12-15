// The `@` file, `/` command and `$` skill completion state: what the caret sits in (`activeTrigger`), the
// options (commands and skills from the folder, one catalog each; files from the folder search, debounced 180 ms),
// the highlighted row and what a selection writes into the draft. Reads are signals.
import { batch, computed, effect, signal, untracked } from "nsh";
import type { HostStore } from "../../core";
import { listCommandEntries, listSkillEntries, type SkillEntry } from "./host-adapters";
import {
  activeTrigger,
  type ActiveTrigger,
  type AutocompleteOption,
  buildCommandOptions,
  buildFileOptions,
  buildSkillOptions,
  type CommandEntry,
  formatQuotedFileMentionPath,
} from "./logic/autocomplete";
import { replaceMention } from "./logic/mention";
import {
  CLIENT_COMMAND_NAMES,
  CLIENT_SLASH_COMMANDS,
  type ClientSlashCommand,
  executeClientCommandSelection,
  type ResolvedClientSlashCommand,
} from "./logic/client-commands";

/** The app's commands as slash rows (use-agent-autocomplete.ts: the client source first). */
const CLIENT_ENTRIES: CommandEntry[] = CLIENT_SLASH_COMMANDS.map((command) => ({
  name: command.name,
  description: command.autocompleteDescription,
  aliases: command.aliases,
  kind: "client",
}));

const FILE_QUERY_DEBOUNCE_MS = 180;
/** useCatalogResults `staleTimeMs`: a catalog older than this is read again when its list opens again. */
const CATALOG_STALE_MS = 5000;

interface Catalog<Entry> {
  key: string;
  at: number;
  entries: Entry[];
  failed?: boolean;
}

export type CompletionsState = ReturnType<typeof createCompletions>;

export function createCompletions(input: {
  host: () => HostStore | undefined;
  directory: () => string | null;
  /** A launcher needs a project; a session with no directory yet is still loading. */
  launcher?: boolean;
  text: () => string;
  caret: () => number;
  focused: () => boolean;
  /** Writes the selection: the new text and where the caret goes. */
  replace: (text: string, caret: number) => void;
  /** An @-mentioned file or folder joins the prompt as a file part. */
  attachPath: (path: string, kind: "file" | "directory") => void;
  /**
   * Runs one of the app's commands (/btw, /side, /account, /exit, /clear, /compact). Without it (a New
   * session draft) they are not listed.
   */
  onClientCommand?: (command: ClientSlashCommand | ResolvedClientSlashCommand) => void;
  /** An immediate client command chosen in the list runs at once (the session is writable). */
  canExecuteClientCommand?: () => boolean;
}) {
  const needsProject = computed(() => input.launcher === true && !input.directory());
  const dismissedAt = signal<string | null>(null);
  const activeIndex = signal(0);
  const commandEntries = signal<Catalog<CommandEntry> | null>(null);
  const skillEntries = signal<Catalog<SkillEntry> | null>(null);
  const fileEntries = signal<{ key: string; entries: { path: string; type: "file" | "directory" }[] } | null>(null);
  const failure = signal<string | null>(null);

  const target = computed<ActiveTrigger | null>(() => (input.focused() ? activeTrigger(input.text(), input.caret()) : null));
  const targetKey = computed(() => {
    const current = target();
    return current ? `${current.kind}:${current.range.start}:${current.range.query}` : null;
  });
  // The mention the caret types, unless Escape dismissed it: what the lists are read for.
  const requested = computed(() => target() !== null && dismissedAt() !== targetKey());
  const requestedKind = computed(() => (requested() ? (target()?.kind ?? null) : null));
  const catalogKey = (kind: "command" | "skill") => `${input.directory()}:${kind}`;

  // The folder's catalog for the open `/` or `$` list: commands for one, skills for the other. A list that opens again
  // after the catalog went stale reads it again, showing the last one meanwhile (TanStack's refetch on mount).
  function readCatalog<Entry>(
    kind: "command" | "skill",
    get: () => Catalog<Entry> | null,
    set: (catalog: Catalog<Entry>) => void,
    read: (host: HostStore, directory: string, signal: AbortSignal) => Promise<Entry[]>,
  ) {
    effect(() => {
      if (requestedKind() !== kind) return;
      const directory = input.directory();
      const host = input.host();
      if (!directory || !host) return;
      const key = `${directory}:${kind}`;
      const cached = untracked(get);
      if (cached?.key === key && Date.now() - cached.at < CATALOG_STALE_MS) return;
      const controller = new AbortController();
      failure.set(null);
      read(host, directory, controller.signal).then(
        (entries) => {
          if (!controller.signal.aborted) set({ key, at: Date.now(), entries });
        },
        (error) => {
          if (controller.signal.aborted) return;
          set({ key, at: Date.now(), entries: [], failed: true });
          failure.set(error instanceof Error ? error.message : String(error));
        },
      );
      return () => controller.abort();
    });
  }
  readCatalog("command", () => commandEntries(), (value) => commandEntries.set(value), listCommandEntries);
  readCatalog("skill", () => skillEntries(), (value) => skillEntries.set(value), listSkillEntries);

  // The folder search for the @query, 180 ms after the last keystroke.
  effect(() => {
    const current = target();
    const directory = input.directory();
    const host = input.host();
    if (!requested() || current?.kind !== "file" || !directory || !host) return;
    const key = `${directory}:${current.range.query}`;
    if (untracked(fileEntries)?.key === key) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      failure.set(null);
      host.findFiles(directory, current.range.query, { limit: 30, signal: controller.signal }).then(
        (entries) => {
          if (!controller.signal.aborted) fileEntries.set({ key, entries });
        },
        (error) => {
          if (controller.signal.aborted) return;
          fileEntries.set({ key, entries: [] });
          failure.set(error instanceof Error ? error.message : String(error));
        },
      );
    }, FILE_QUERY_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  });

  /** The open catalog, when it is the folder's. */
  const catalog = <Entry>(kind: "command" | "skill", store: () => Catalog<Entry> | null) => {
    const entries = store();
    return entries && entries.key === catalogKey(kind) ? entries : null;
  };

  const options = computed((): AutocompleteOption[] => {
    const current = target();
    if (!requested() || !current || !input.directory()) return [];
    if (current.kind === "command") {
      const entries = catalog("command", commandEntries);
      // A failed list shows its error row alone. The client commands would otherwise stay behind it
      // for Enter to pick, /exit among them.
      if (!entries || entries.failed) return [];
      // A client command owns its name and aliases; a native command with the same name is hidden.
      const available = input.onClientCommand
        ? [...CLIENT_ENTRIES, ...entries.entries.filter((entry) => !CLIENT_COMMAND_NAMES.has(entry.name))]
        : entries.entries;
      return buildCommandOptions({ entries: available, query: current.range.query });
    }
    if (current.kind === "skill") {
      const entries = catalog("skill", skillEntries);
      return entries && !entries.failed ? buildSkillOptions({ skills: entries.entries, query: current.range.query }) : [];
    }
    const entries = fileEntries();
    if (!entries) return [];
    return buildFileOptions(entries.entries);
  });

  // A `$` that names no skill is text, as is one typed while the skills load: no list shows for it.
  const open = computed(() => requested() && (target()?.kind !== "skill" || options().length > 0));
  const kind = () => (open() ? (target()?.kind ?? null) : null);

  const loading = computed(() => {
    const current = target();
    if (!open() || !current || needsProject()) return false;
    if (current.kind === "command") return catalog("command", commandEntries) === null;
    if (current.kind === "skill") return false;
    return fileEntries()?.key !== `${input.directory()}:${current.range.query}`;
  });

  // The list is drawn above the input with its best match last: the cursor starts there.
  effect(() => {
    const count = options().length;
    targetKey();
    activeIndex.set(Math.max(0, count - 1));
  });

  /**
   * The text and caret after choosing `option` where the caret is, or nothing when
   * it ran a client command instead of completing, or the caret no longer rests on the mention the option is for.
   */
  function select(option: AutocompleteOption) {
    const current = untracked(target);
    if (!current) return;
    const text = untracked(input.text);
    const { kind, range } = current;
    if (kind === "file") {
      if (option.kind !== "file" && option.kind !== "directory") return;
      const next = replaceMention(text, range, formatQuotedFileMentionPath(option.id), false);
      batch(() => {
        input.replace(next.text, next.caret);
        input.attachPath(option.id, option.kind === "directory" ? "directory" : "file");
      });
      return;
    }
    if (option.kind !== kind) return;
    const ran =
      kind === "command" &&
      executeClientCommandSelection({
        id: option.id,
        text,
        onClientCommand: input.onClientCommand,
        canExecute: input.canExecuteClientCommand?.() ?? false,
      });
    if (ran) return;
    const next = replaceMention(text, range, (kind === "skill" ? "$" : "/") + option.id, true);
    input.replace(next.text, next.caret);
  }

  return {
    open,
    kind,
    options,
    loading,
    /** No folder to read catalogs for: the empty list says a project is needed. */
    needsProject,
    failure: () => needsProject() ? null : failure(),
    activeIndex: () => activeIndex(),
    setActiveIndex: (index: number) => activeIndex.set(index),
    move(delta: 1 | -1) {
      const count = untracked(options).length;
      if (!count) return;
      activeIndex.set((untracked(activeIndex) + delta + count) % count);
    },
    /** Enter / Tab: takes the highlighted option. False when there is none (the key goes on). */
    accept(): boolean {
      const option = untracked(options)[untracked(activeIndex)];
      if (!option) return false;
      select(option);
      return true;
    },
    select,
    /**
     * Escape: a command typed as the whole message is cleared (the source's behavior), anything else
     * just closes the list until the caret moves to another completion.
     */
    escape() {
      const current = untracked(target);
      if (current?.kind === "command" && current.range.end === untracked(input.text).length) {
        input.replace("", 0);
        return;
      }
      dismissedAt.set(untracked(targetKey));
    },
  };
}