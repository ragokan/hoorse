// The session's task list read from its whole history: OpenCode keeps the native todo list in the last successful
// `todowrite` input, so the scan pages back through the assistant messages (from the rewind
// point after a rewind) until it finds one. A finished scan is kept, per host and session, in NSH
// `Storage` (`@hoorse:todo-scans`, the app's AsyncStorage key) and reused while the session's
// update time, rewind state and newest assistant message are unchanged.
import { Storage, untracked, type Accessor } from "nsh";
import type { HostStore } from "./host-store";
import type { SessionTimeline } from "./session-timeline";
import { createMessagePageReader, type ReadMessagePage } from "../model/fork";
import type { TodoEntry } from "../model/chat-types";
import type { AssistantMessage, MessageInfo, OpenCodeEvent } from "../types";
import { ExtResource, bindToHost, type ReadState, type Retainable } from "../ext/resource";

function normalize(todos: unknown): TodoEntry[] {
  if (!Array.isArray(todos)) return [];
  return todos.flatMap((todo: unknown) => {
    if (!todo || typeof todo !== "object" || !("content" in todo)) return [];
    if (typeof todo.content !== "string" || todo.content === "") return [];
    let status: NonNullable<TodoEntry["status"]> = "pending";
    if ("status" in todo && (todo.status === "in_progress" || todo.status === "completed" || todo.status === "cancelled"))
      status = todo.status;
    return [{ text: todo.content, completed: status === "completed", status }];
  });
}

interface Scan {
  revert: string;
  updated: number;
  head?: { id: string; write: string | undefined };
  todos: TodoEntry[];
}
/** One session's scan memory. */
export interface TodoScanSlot {
  scan?: Scan;
  revision: number;
  /** Where this session's finished scan is kept across launches. */
  key?: string;
  hydrated?: boolean;
}
const MAX_SESSIONS = 128;

// A session with no todo can only be proven so by reading every assistant message, and the answer
// is as cheap to keep as the scan was to make: it holds until the session's update time, rewind
// state or newest assistant message changes, which is what `confirmHead` checks on the next read.
// A launch starts without the in-memory scans, so the finished ones are kept here too.
export const TODO_SCANS_KEY = "@hoorse:todo-scans";
let scanWrites: Promise<void> = Promise.resolve();

function storedScan(value: unknown): value is Scan {
  if (!value || typeof value !== "object") return false;
  const scan = value as Partial<Scan>;
  const head = scan.head;
  return (
    typeof scan.revert === "string" &&
    typeof scan.updated === "number" &&
    Array.isArray(scan.todos) &&
    scan.todos.every(
      (todo) => !!todo && typeof todo.text === "string" && typeof todo.completed === "boolean" && typeof todo.status === "string",
    ) &&
    (head === undefined || (typeof head.id === "string" && (head.write === undefined || typeof head.write === "string")))
  );
}
let storedScansCache: Record<string, Scan> | null = null;
let storedScansLoad: Promise<Record<string, Scan> | null> | null = null;

async function readStoredScans(): Promise<Record<string, Scan>> {
  if (storedScansCache) return storedScansCache;
  if (!storedScansLoad) {
    storedScansLoad = (async () => {
      try {
        const parsed: unknown = JSON.parse((await Storage.getItem(TODO_SCANS_KEY)) ?? "{}");
        if (!parsed || typeof parsed !== "object") return {};
        return Object.fromEntries(Object.entries(parsed).filter(([, scan]) => storedScan(scan)));
      } catch {
        return null;
      }
    })();
  }
  const loaded = await storedScansLoad;
  if (!loaded) {
    storedScansLoad = null;
    return {};
  }
  storedScansCache ??= loaded;
  return storedScansCache;
}
function keepScan(key: string, scan: Scan | undefined) {
  // Writes change and write the one cached record, so they run one at a time. The cache only takes the
  // new record once the write lands; a failed write leaves the stored one in place.
  async function write() {
    const scans = { ...(await readStoredScans()) };
    delete scans[key];
    if (scan) scans[key] = scan;
    const keys = Object.keys(scans);
    for (const old of keys.slice(0, Math.max(0, keys.length - MAX_SESSIONS))) delete scans[old];
    await Storage.setItem(TODO_SCANS_KEY, JSON.stringify(scans));
    storedScansCache = scans;
  }
  // The stored scan only seeds the next launch; a failed write means that launch scans again.
  scanWrites = scanWrites.then(write, write).catch(() => undefined);
}
/** Resolves once the queued scan writes are stored (tests). */
export function todoScanWrites(): Promise<void> {
  return scanWrites;
}
/** The scan a previous launch kept, taken once and only if nothing has scanned since. */
async function hydrate(slot: TodoScanSlot) {
  if (slot.hydrated || !slot.key) return;
  slot.hydrated = true;
  const revision = slot.revision;
  const saved = (await readStoredScans())[slot.key];
  if (saved && !slot.scan && slot.revision === revision) slot.scan = saved;
}

function assistantWrite(message: AssistantMessage) {
  // A pending tool or message may still acquire a write after the pane is released.
  const terminal =
    !!message.time?.completed &&
    !message.content.some((part) => part.type === "tool" && (part.state.status === "running" || part.state.status === "streaming"));
  const tool = message.content.findLast(
    (part) => part.type === "tool" && part.name === "todowrite" && part.state.status === "completed",
  );
  if (tool?.type === "tool" && tool.state.status === "completed")
    return { terminal, write: JSON.stringify(tool.state.input.todos), todos: normalize(tool.state.input.todos) };
  return { terminal, write: undefined, todos: undefined };
}

/**
 * Whether the newest assistant message is still the head a scan knew, finished and with the same
 * write. The common check finds it: reading only that message costs far less than a full page of
 * assistant messages with their tool output.
 */
async function confirmHead(
  page: ReadMessagePage,
  sessionID: string,
  signal: AbortSignal,
  previous: Scan | undefined,
  revertID: string | undefined,
) {
  const head = previous?.head;
  // A rewind reads every message type, so it has no assistant-only head to compare.
  if (!head || revertID) return false;
  const probe = await page({ sessionID, limit: 1, type: "assistant", order: "desc" }, signal);
  const newest = probe.data[0];
  if (newest?.type !== "assistant") return false;
  const { terminal, write } = assistantWrite(newest);
  return terminal && newest.id === head.id && write === head.write;
}

async function scanHistory(
  host: HostStore,
  sessionID: string,
  signal: AbortSignal,
  revertID: string | undefined,
  previous: Scan | undefined,
) {
  let head: Scan["head"];
  let terminal = true;
  const page = createMessagePageReader(
    (input, abortSignal) =>
      host.api.listMessages(
        input.sessionID,
        {
          ...(input.limit !== undefined ? { limit: input.limit } : {}),
          ...(input.order ? { order: input.order } : {}),
          ...(input.cursor ? { cursor: input.cursor } : {}),
          ...(input.type ? { type: input.type } : {}),
        },
        abortSignal,
      ),
    new Map(),
    (input, abortSignal) => host.api.messageIndex(input, abortSignal),
  );
  let pastRevert = !revertID;
  let cursor: string | undefined;
  const cursors = new Set<string>();
  if (await confirmHead(page, sessionID, signal, previous, revertID))
    return { terminal: true, head: previous!.head, todos: previous!.todos };
  for (;;) {
    const result = await page(
      { sessionID, limit: 50, ...(!revertID ? { type: "assistant" } : {}), ...(cursor ? { cursor } : { order: "desc" as const }) },
      signal,
    );
    for (const message of result.data as MessageInfo[]) {
      if (!pastRevert) {
        if (message.id === revertID) pastRevert = true;
        continue;
      }
      if (message.type !== "assistant") continue;
      const { terminal: finished, write, todos } = assistantWrite(message);
      terminal &&= finished;
      head ??= { id: message.id, write };
      if (todos) return { terminal, head, todos };
      if (previous?.head?.id === message.id && previous.head.write === write) return { terminal, head, todos: previous.todos };
    }
    const next = result.cursor?.next;
    if (!next) {
      if (!pastRevert) throw new Error("Could not locate the session rewind boundary.");
      return { terminal, head, todos: [] };
    }
    if (cursors.has(next)) throw new Error("Todo history did not advance.");
    cursors.add(next);
    cursor = next;
  }
}

/**
 * The session's current native task list: the session is read
 * (`session.get`) for its update time and rewind, then the history is scanned. With `slot`, a
 * finished scan is kept and reused.
 */
export async function readSessionTodos(
  host: HostStore,
  sessionID: string,
  signal: AbortSignal,
  slot?: TodoScanSlot,
): Promise<TodoEntry[]> {
  const revision = slot ? ++slot.revision : undefined;
  // The saved scan loads with the session read, not after it.
  const [session] = await Promise.all([host.api.getSession(sessionID, signal), slot ? hydrate(slot) : undefined]);
  signal.throwIfAborted();
  const revert = JSON.stringify(session.revert ?? null);
  const updated = session.time?.updated;
  // A changed timestamp cannot distinguish an append from an edit to an older message.
  const previous =
    typeof updated === "number" && slot?.scan?.updated === updated && slot.scan.revert === revert ? slot.scan : undefined;
  const revertID = (session.revert as { messageID?: string } | undefined)?.messageID;
  const { terminal, head, todos } = await scanHistory(host, sessionID, signal, revertID, previous);
  signal.throwIfAborted();
  if (slot && slot.revision === revision) {
    slot.scan = terminal && typeof updated === "number" ? { revert, updated, ...(head ? { head } : {}), todos } : undefined;
    if (slot.key) keepScan(slot.key, slot.scan);
  }
  return todos;
}

/**
 * A todo write's own list: `metadata.todos` carries the whole list it wrote (the tool's input), so it is the list a
 * scan would find. Undefined when it is missing or an entry is not a todo: the list is read instead.
 */
function writtenTodos({ type, data }: OpenCodeEvent): TodoEntry[] | undefined {
  if (type !== "session.tool.success") return undefined;
  const todos = (data as { metadata?: { todos?: unknown } } | undefined)?.metadata?.todos;
  if (!Array.isArray(todos)) return undefined;
  const parses = todos.every((todo: unknown) => !!todo && typeof todo === "object" && typeof (todo as { content?: unknown }).content === "string");
  return parses ? normalize(todos) : undefined;
}

function isTodoWrite({ type, data }: OpenCodeEvent) {
  // Success includes todos even for [] (clear); other tools and rejected writes do not.
  const todo =
    type === "session.tool.success" &&
    !!data &&
    typeof data === "object" &&
    "metadata" in data &&
    !!data.metadata &&
    typeof data.metadata === "object" &&
    "todos" in data.metadata;
  return todo || type.startsWith("session.revert.");
}

/**
 * A session's task list from its whole history (`createSessionTodoSource`), as a
 * read (`state()`, tracked). Retained, it reads on a connected host and again after a rewind
 * (`session.revert.*`), a stream reset or a todo write (`session.tool.success` carrying todos) whose list
 * doesn't parse; a write's own list replaces it without a read (`writtenTodos`); a resumed stream keeps it. The composer shows the stream's tasks until it is ready (the app's
 * `seed`), and starts it after first paint (`scheduleTaskScan`: 1.5 s).
 */
export class SessionTodos implements Retainable {
  private readonly resource: ExtResource<TodoEntry[]>;
  private consumers = 0;
  private stops: (() => void)[] = [];
  /** The frame listener (`retain`), kept past the last release while the list is kept with its chat's timeline. */
  private watch: (() => void) | null = null;
  /** The chat's timeline at the last release: while that one stays open (resident or lingering), its events keep coming. */
  private keptWith: SessionTimeline | undefined;

  constructor(
    private readonly host: HostStore,
    readonly sessionID: string,
    private readonly slot: TodoScanSlot,
  ) {
    this.resource = new ExtResource("session todos", (signal) => readSessionTodos(host, sessionID, signal, slot));
  }

  readonly state: Accessor<ReadState<TodoEntry[]>> = () => this.resource.state();

  retain(): () => void {
    if (++this.consumers === 1) {
      const slot = this.slot;
      const ownWrite = (event: OpenCodeEvent) =>
        isTodoWrite(event) && (event.data as { sessionID?: unknown } | undefined)?.sessionID === this.sessionID;
      this.stops.push(this.host.events.leaseSession(this.sessionID));
      // Ahead of the binding's own listener, so the scan is dropped before the read these frames start
      // takes the slot's revision. A reset drops it once per new stream generation (core's reset has no
      // generation); a successful tool can belong to an older still-running assistant message.
      this.watch ??= this.host.events.subscribe((frame) => {
        const write = frame.type === "event" && ownWrite(frame.event);
        if (frame.type === "reset" ? frame.reason !== "reconnect" : write) {
          slot.scan = undefined;
          slot.revision++;
        }
        // Kept while away: a write (unless its own list applies), a reset or drop, a resume that adds the session or its
        // timeline closing makes it stale.
        if (this.consumers > 0 || (frame.type === "event" && (!write || this.applyWrite(frame.event)))) return;
        if (frame.type === "resumed" && !frame.added?.sessions.includes(this.sessionID) && untracked(() => this.host.timeline(this.sessionID)) === this.keptWith) return;
        this.resource.invalidate();
        this.unwatch();
      });
      // A replayed stream carries every todo write and rewind it missed, so the held list stays
      // current: it needs no read after `resumed`, only after a reset. So does a list kept with its chat's
      // timeline while that stays open.
      if (this.keptWith && this.keptWith === untracked(() => this.host.timeline(this.sessionID)) && this.host.connected()) this.resource.resume();
      this.keptWith = undefined;
      const binding = bindToHost(this.host, [this.resource], { events: (event) => ownWrite(event) && !this.applyWrite(event) });
      this.stops.push(() => binding.release(), this.resource.retain());
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (--this.consumers > 0) return;
      const ready = untracked(this.resource.phase) === "ready";
      for (const stop of this.stops.splice(0)) stop();
      this.keptWith = ready ? untracked(() => this.host.timeline(this.sessionID)) : undefined;
      if (!this.keptWith) this.unwatch();
    };
  }

  /** Puts a todo write's own list in place of a read one (shown, or kept while away); false when it has none to apply. */
  private applyWrite(event: OpenCodeEvent): boolean {
    const todos = writtenTodos(event);
    const state = untracked(this.resource.state);
    const held = state.phase === "ready" || (state.phase === "disconnected" && this.consumers === 0 && state.data !== undefined);
    if (!todos || !held) return false;
    this.resource.patch(() => todos);
    return true;
  }

  private unwatch() {
    this.watch?.();
    this.watch = null;
    this.keptWith = undefined;
  }

  /** Scans again (Retry). */
  refresh(): Promise<void> {
    return this.resource.refresh();
  }

  dispose() {
    this.unwatch();
    for (const stop of this.stops.splice(0)) stop();
    this.consumers = 0;
    this.resource.dispose();
  }
}

/** Per-host scan slots, most recently used last, at most 128. */
export function todoScanSlot(slots: Map<string, TodoScanSlot>, hostID: string, sessionID: string): TodoScanSlot {
  let slot = slots.get(sessionID);
  if (!slot) slot = { revision: 0, key: `${hostID}:${sessionID}` };
  slots.delete(sessionID);
  slots.set(sessionID, slot);
  if (slots.size > MAX_SESSIONS) slots.delete(slots.keys().next().value!);
  return slot;
}