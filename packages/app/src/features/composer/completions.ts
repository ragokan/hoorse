// The `@` file, `/` command, `$` skill and `#` issue completion state: what the caret sits in (`activeTrigger`), the
// options (commands and skills from the folder, one catalog each; files from the folder search and issues from the
// GitHub search, debounced 180 ms), the highlighted row and what a selection writes into the draft. Reads are signals.
import { batch, computed, effect, linkedSignal, signal, untracked } from "nsh";
import { GH_NOTE, type WorkSearchResponse, type WorkSearchScope } from "@hoorse/protocol/work";
import type { HostStore } from "../../core";
import { pickHash } from "./hash-links";
import { listCommandEntries, listSkillEntries, type SkillEntry } from "./host-adapters";
import {
  activeTrigger,
  type ActiveTrigger,
  type AutocompleteOption,
  buildCommandOptions,
  buildFileOptions,
  buildHashOptions,
  buildSkillOptions,
  type CommandEntry,
  formatQuotedFileMentionPath,
  narrowHashItems,
} from "./logic/autocomplete";
import { replaceMention } from "./logic/mention";
import {
  CLIENT_COMMAND_NAMES,
  CLIENT_SLASH_COMMANDS,
  type ClientSlashCommand,
  executeClientCommandSelection,
  type ResolvedClientSlashCommand,
} from "./logic/client-commands";

/** The app's commands as slash rows (client commands come first). */
const CLIENT_ENTRIES: CommandEntry[] = CLIENT_SLASH_COMMANDS.map((command) => ({
  name: command.name,
  description: command.autocompleteDescription,
  aliases: command.aliases,
  kind: "client",
}));

const FILE_QUERY_DEBOUNCE_MS = 180;

/** A `#` query that could be an issue's number: nothing yet, or digits. The list shows its note for these; a word with no match is text. */
const NUMBER_QUERY = /^\d*$/;

/** The one line the `#` list says when it has no rows, or null when it has nothing to say. */
function hashNote(response: WorkSearchResponse | undefined, error: unknown, query: string): string | null {
  if (error !== undefined) {
    return error instanceof Error ? error.message : String(error);
  }
  if (!response) return null;
  if (response.gh !== "ok") return GH_NOTE[response.gh];
  if (response.repos === 0) return "No GitHub repository in this folder";
  if (response.items.length > 0) return null;
  if (response.failed > 0 && response.failed >= response.searched) return "GitHub could not be read";
  if (response.repos > response.searched) return `Nothing in the first ${response.searched} of ${response.repos} repositories`;
  return query === "" ? "No open issues or pull requests" : "No issue or pull request with that number";
}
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
  /**
   * The id the `#` picks are kept under, and the session whose folder the `#` list reads the repositories of. A New
   * session draft (`launcher`) passes its own id and the list reads the picked project's folder instead: with none
   * picked, as without an id, a `#` is text.
   */
  sessionId?: string;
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
  const commandEntries = signal<Catalog<CommandEntry> | null>(null);
  const skillEntries = signal<Catalog<SkillEntry> | null>(null);
  const fileEntries = signal<{ key: string; entries: { path: string; type: "file" | "directory" }[]; failed?: true } | null>(null);
  const failure = signal<string | null>(null);

  // What the `#` list reads the repositories of, or null when a `#` is text.
  const hashScope = computed<WorkSearchScope | null>(() => {
    if (!input.sessionId) return null;
    if (!input.launcher) return { sessionID: input.sessionId };
    const folder = input.directory();
    return folder ? { folder } : null;
  });
  const hashScopeKey = computed(() => JSON.stringify(hashScope()));
  const target = computed<ActiveTrigger | null>(() => {
    const found = input.focused() ? activeTrigger(input.text(), input.caret()) : null;
    return found?.kind === "hash" && !hashScope() ? null : found;
  });
  const targetKey = computed(() => {
    const current = target();
    return current ? `${current.kind}:${current.range.start}:${current.range.query}` : null;
  });
  // The mention the caret types, unless Escape dismissed it: what the lists are read for.
  const requested = computed(() => target() !== null && dismissedAt() !== targetKey());
  const requestedKind = computed(() => (requested() ? (target()?.kind ?? null) : null));
  // Whether a `#` search is going: the list is open on a hash with a host and a scope to ask.
  const hashSearching = computed(() => requested() && target()?.kind === "hash" && !!input.host() && !!hashScope());
  // The key an answer is for: the scope and the query.
  const hashKey = (query: string) => `${hashScopeKey()}:${query}`;
  // The `#` search's answer for the query it names, or the error it ended with. It starts over when the search ends,
  // so a `#` typed again asks again (the plugin answers from its cache), and when the host or the folder it reads
  // changes (a New session draft's pick), so no row of the old one stays.
  const hashAnswer = linkedSignal<{ key: string; response?: WorkSearchResponse; error?: unknown } | null>(() => {
    hashSearching();
    hashScopeKey();
    input.host();
    return null;
  });
  // What a list was read from: the folder, on this connection of the host (`connectionEpoch`), so a list read
  // before the host dropped, its error included, is asked again once it is back.
  const source = () => `${input.directory()}:${input.host()?.connectionEpoch()}`;
  const catalogKey = (kind: "command" | "skill") => `${source()}:${kind}`;
  const fileKey = (query: string) => `${source()}:${query}`;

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
      const key = catalogKey(kind);
      const cached = untracked(get);
      if (cached?.key === key && !cached.failed && Date.now() - cached.at < CATALOG_STALE_MS) return;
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
    const key = fileKey(current.range.query);
    const cached = untracked(fileEntries);
    if (cached?.key === key && !cached.failed) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      failure.set(null);
      host.findFiles(directory, current.range.query, { limit: 30, signal: controller.signal }).then(
        (entries) => {
          if (!controller.signal.aborted) fileEntries.set({ key, entries });
        },
        (error) => {
          if (controller.signal.aborted) return;
          fileEntries.set({ key, entries: [], failed: true });
          failure.set(error instanceof Error ? error.message : String(error));
        },
      );
    }, FILE_QUERY_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  });

  // The GitHub search for the #query, 180 ms after the last keystroke, cancelled by the next. The answer is kept while the
  // list is open (hashAnswer).
  effect(() => {
    const current = target();
    const host = input.host();
    const scope = hashScope();
    if (!hashSearching() || current?.kind !== "hash" || !host || !scope) return;
    const query = current.range.query;
    const key = hashKey(query);
    if (untracked(hashAnswer)?.key === key) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      host.searchHash(scope, query, { signal: controller.signal }).then(
        (response) => {
          if (!controller.signal.aborted) hashAnswer.set({ key, response });
        },
        (error) => {
          if (!controller.signal.aborted) hashAnswer.set({ key, error });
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
    if (current.kind === "hash") {
      const answer = hashAnswer();
      if (!answer?.response) return [];
      // The last answer's rows stay while the next is awaited, narrowed to what is typed now.
      const query = current.range.query;
      const items = answer.key === hashKey(query) ? answer.response.items : narrowHashItems(answer.response.items, query);
      return buildHashOptions(items, answer.response.repos > 1);
    }
    const entries = fileEntries();
    if (!entries) return [];
    return buildFileOptions(entries.entries);
  });

  // The `#` list's view of its query: whether its answer is still to come, and the line to say when there are no rows.
  const hashView = computed(() => {
    const current = target();
    if (!requested() || current?.kind !== "hash") return null;
    const answer = hashAnswer();
    const query = current.range.query;
    const waiting = answer?.key !== hashKey(query);
    // While the next query's answer is awaited the last rows stay, narrowed to the query (`options`).
    const note = answer ? hashNote(answer.response, answer.error, query) : null;
    return { waiting, note, number: NUMBER_QUERY.test(query) };
  });

  // A `$` that names no skill is text, as is one typed while the skills load: no list shows for it. A `#` lists while
  // it searches and with its rows; with none it says why for a number or nothing (no `gh`, no repository), and a word
  // that matches nothing is text.
  const open = computed(() => {
    if (!requested()) return false;
    const kind = target()?.kind;
    if (kind === "skill") return options().length > 0;
    if (kind === "hash") {
      const view = hashView();
      return !!view && (view.waiting || options().length > 0 || (view.note !== null && view.number));
    }
    return true;
  });
  const kind = () => (open() ? (target()?.kind ?? null) : null);

  const loading = computed(() => {
    const current = target();
    if (!open() || !current || needsProject()) return false;
    if (current.kind === "command") return catalog("command", commandEntries) === null;
    if (current.kind === "skill") return false;
    if (current.kind === "hash") return hashView()?.waiting ?? false;
    return fileEntries()?.key !== fileKey(current.range.query);
  });

  // The list is drawn above the input with its best match last: the cursor starts there.
  const activeIndex = linkedSignal(() => {
    targetKey();
    return Math.max(0, options().length - 1);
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
    if (kind === "hash") {
      if (!option.item || !input.sessionId) return;
      const next = replaceMention(text, range, pickHash(input.sessionId, option.item, text), true);
      input.replace(next.text, next.caret);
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
    /** The `#` list's line when it has no rows (no `gh`, no repository, no match, a failed read); null for any other list. */
    emptyText: () => hashView()?.note ?? null,
    activeIndex: () => activeIndex(),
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
     * Escape: a command typed as the whole message is cleared, anything else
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