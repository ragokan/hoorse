// The Work part of the TUI sidebar: Needs you (the session's `needs_user` items plus native pending
// permissions, forms and the last run error), Links (live state from `work.state`) and Repository.
// Pure row layout lives in work-rows.ts; this file turns rows into nodes on the Dom interface,
// polls `work.state` every 30 s while the shown session has links or a repository and plays the
// attention sound when a need appears after mount.
import type { Plugin } from "@opencode/plugin/tui";
import { WorkStateRpc } from "../work/rpc";
import { NeedsResolveRpc } from "./work-rpc";
import { GH_NOTE, readWork, type WorkRecord, type WorkStateResponse } from "../work/shared";
import {
  sectionText,
  workSections,
  type NeedEntry,
  type RowAction,
  type Section,
  type Segment,
  type Tone,
} from "./work-rows";
import { openNeedDialog } from "./work-dialog";
import type { Dom } from "./sidebar";

/** Runs `run` every `ms` until the returned stop; tests drive it by hand. */
export type Every = (run: () => Promise<void>, ms: number) => () => void;
const every: Every = (run, ms) => {
  const timer = setInterval(() => void run(), ms);
  return () => clearInterval(timer);
};

export const WORK_POLL_MS = 30_000;

/** The theme tokens the work rows use. */
export interface WorkTheme {
  readonly base: unknown;
  readonly muted: unknown;
  readonly warning: unknown;
  readonly success: unknown;
  readonly danger: unknown;
  readonly border: unknown;
  readonly hover: unknown;
}

export function workTheme(context: Pick<Plugin.Context, "theme">): WorkTheme {
  const { theme } = context;
  return {
    base: theme.text.base,
    muted: theme.text.muted,
    warning: theme.text.feedback.warning.base,
    success: theme.text.feedback.success?.base ?? theme.text.muted,
    danger: theme.text.feedback.error.base,
    border: theme.border?.base ?? theme.text.muted,
    hover:
      theme.background?.action?.primary?.$hovered ??
      theme.background?.raised?.base ??
      theme.text.muted,
  };
}

function toneColor(theme: WorkTheme, tone: Tone): unknown {
  switch (tone) {
    case "warning":
      return theme.warning;
    case "success":
      return theme.success;
    case "danger":
      return theme.danger;
    case "muted":
    case "dim":
      return theme.muted;
    default:
      return theme.base;
  }
}

/** A colour span inside a text line; OpenTUI takes the colour through `style.fg`, not `fg`. */
export function span(dom: Dom, fg: unknown, value: string): object {
  const node = dom.createElement("span");
  dom.setProp(node, "style", { fg });
  dom.insertNode(node, dom.createTextNode(value));
  return node;
}

/** A row of coloured segments as one OpenTUI text node. */
export function rowText(dom: Dom, theme: WorkTheme, segments: readonly Segment[]): object {
  const node = dom.createElement("text");
  for (const segment of segments)
    dom.insertNode(node, span(dom, toneColor(theme, segment.tone), segment.text));
  return node;
}

/** A bold title in the base text colour. */
export function titleText(dom: Dom, theme: WorkTheme, value: string): object {
  const node = dom.createElement("text");
  dom.setProp(node, "fg", theme.base);
  const b = dom.createElement("b");
  dom.insertNode(b, dom.createTextNode(value));
  dom.insertNode(node, b);
  return node;
}

/** Opens a URL with the platform's opener, detached; errors are ignored. */
export function openUrl(url: string): void {
  if (!url) return;
  try {
    const command = process.platform === "darwin" ? "open" : "xdg-open";
    const child = Bun.spawn([command, url], { stdio: ["ignore", "ignore", "ignore"] });
    void child.exited.catch(() => {});
  } catch {}
}

/** Pending permissions, forms and the last run error of a session as Needs you entries. */
export function nativeNeeds(
  context: Pick<Plugin.Context, "data">,
  sessionID: string,
  errors: Readonly<Record<string, string>>,
  seen: Map<string, number>,
  now: number,
): NeedEntry[] {
  const out: NeedEntry[] = [];
  const at = (key: string) => {
    const known = seen.get(key);
    if (known !== undefined) return known;
    seen.set(key, now);
    return now;
  };
  const session = context.data.session;
  try {
    for (const request of session.permission?.list(sessionID) ?? []) {
      const what = request.resources?.[0] ?? request.action;
      out.push({
        key: `perm:${request.id}`,
        title: `Permission · ${what}`,
        created: at(`perm:${request.id}`),
        action: { kind: "session", sessionID },
      });
    }
  } catch {}
  try {
    for (const form of session.form?.list(sessionID) ?? []) {
      out.push({
        key: `form:${form.id}`,
        title: `Question · ${form.title}`,
        created: at(`form:${form.id}`),
        action: { kind: "session", sessionID },
      });
    }
  } catch {}
  const message = errors[sessionID];
  if (message) {
    const oneLine = message.replace(/\s+/g, " ").trim();
    out.push({
      key: `error:${sessionID}:${oneLine}`,
      title: `Error · ${oneLine}`,
      created: at(`error:${sessionID}:${oneLine}`),
      action: { kind: "session", sessionID },
    });
  }
  return out;
}

function isWorkState(value: unknown): value is WorkStateResponse {
  return (
    typeof value === "object" &&
    value !== null &&
    "links" in value &&
    "repo" in value &&
    "gh" in value
  );
}

export interface WorkSidebarOptions {
  every?: Every;
  now?: () => number;
  open?: (url: string) => void;
  navigate?: (sessionID: string) => void;
}

/** A token that changes when any colour the Work section draws has changed. */
function themeTokenOf(context: Pick<Plugin.Context, "theme">): string {
  const t = context.theme;
  return JSON.stringify([
    t.text.base,
    t.text.muted,
    t.text.feedback.warning.base,
    t.text.feedback.success.base,
    t.text.feedback.error.base,
    t.border.base,
    t.background?.action?.primary?.$hovered ?? t.background?.raised?.base ?? t.text.muted,
  ]);
}

export interface WorkSidebar {
  /** The accessor a slot render returns for `sessionID`: re-runs reactively on record/state changes. */
  view(sessionID: () => string): () => object[];
  /** Polls every 30 s while the shown session has links or a repository. */
  tick(): Promise<void>;
  /** Stops the poller and forgets the shown session. */
  stop(): void;
}

export function createWorkSidebar(
  context: Plugin.Context,
  dom: Dom,
  options: WorkSidebarOptions = {},
): WorkSidebar {
  const now = options.now ?? (() => Date.now());
  const open = options.open ?? openUrl;
  const navigate =
    options.navigate ??
    ((sessionID: string) => context.ui.router.navigate({ type: "session", sessionID }));
  const [state, setState] = context.storage.memory("work-sidebar", {
    initial: { states: {} as Record<string, WorkStateResponse>, clock: 0 },
  }) as [
    { states: Record<string, WorkStateResponse>; clock: number },
    (mutate: (draft: { states: Record<string, WorkStateResponse>; clock: number }) => void) => void,
  ];
  let stopped = false;
  let shownSession: string | undefined;
  const inFlight = new Set<string>();
  const seen = new Map<string, number>();
  const errors: Record<string, string> = {};
  const mountedNeeds = new Map<string, Set<string>>();
  const lastPolled = new Set<string>();
  let sawFirst = false;
  const stopErrors = [
    context.data.on("session.execution.failed", ({ data }) => {
      errors[data.sessionID] = data.error.message || data.error.type;
    }),
    context.data.on("session.execution.started", ({ data }) => {
      delete errors[data.sessionID];
    }),
  ];

  function recordOf(sessionID: string): WorkRecord | null {
    const session = context.data.session.get(sessionID);
    return session ? readWork(session) : null;
  }

  async function poll(sessionID: string) {
    if (stopped || inFlight.has(sessionID)) return;
    inFlight.add(sessionID);
    try {
      const rpc = context.client.rpc(WorkStateRpc);
      const answer: unknown = await rpc["work.state"]({ sessionID });
      if (stopped) return;
      if (isWorkState(answer))
        setState((draft) => {
          draft.states[sessionID] = answer;
        });
    } catch {
      // Keep the last answer on any error, policy errors included.
    } finally {
      inFlight.delete(sessionID);
    }
  }

  /** After the first read, work.state polls only while the shown session has links or a repository. */
  function shouldPoll(sessionID: string): boolean {
    const record = recordOf(sessionID);
    return Boolean(record?.links.length) || state.states[sessionID]?.repo != null;
  }

  async function pollShown() {
    if (stopped) return;
    const sessionID = shownSession;
    if (sessionID && shouldPoll(sessionID)) await poll(sessionID);
  }
  /** The 30 s timer always bumps the store's clock so ages redraw, then refreshes work.state when due. */
  async function tick() {
    if (stopped) return;
    setState((draft) => {
      draft.clock = now();
    });
    await pollShown();
  }
  const stopPolling = (options.every ?? every)(tick, WORK_POLL_MS);

  function attention(sessionID: string, added: boolean) {
    if (!added || !sawFirst) return;
    const session = context.data.session.get(sessionID);
    void Promise.resolve(
      context.attention?.notify({
        title: session?.title,
        message: "Needs you",
        notification: session?.parentID === undefined ? { when: "blurred" } : false,
        sound: { name: "question", when: "always" },
      }),
    ).catch(() => {});
  }

  function activate(action: RowAction) {
    if (action.kind === "url") {
      open(action.url);
      return;
    }
    if (action.kind === "session") {
      navigate(action.sessionID);
      return;
    }
    if (!action.own) {
      navigate(action.sessionID);
      return;
    }
    const record = recordOf(action.sessionID);
    const need = record?.needs.find((entry) => entry.id === action.needID);
    if (!need) return;
    const rpc = context.client.rpc(NeedsResolveRpc) as {
      "annotations.apply"(input: unknown): Promise<unknown>;
    };
    openNeedDialog({
      sessionID: action.sessionID,
      need,
      sessionTitle: context.data.session.get(action.sessionID)?.title,
      context,
      dom,
      rpc,
      now,
    });
  }

  function rowNode(theme: WorkTheme, row: Section["rows"][number]): object {
    const box = dom.createElement("box");
    dom.setProp(box, "height", 1);
    dom.setProp(box, "flexDirection", "row");
    dom.insertNode(box, rowText(dom, theme, row.segments));
    if (row.action) {
      const action = row.action;
      dom.setProp(box, "onMouseUp", () => activate(action));
      dom.setProp(box, "onMouseOver", () => dom.setProp(box, "backgroundColor", theme.hover));
      dom.setProp(box, "onMouseOut", () => dom.setProp(box, "backgroundColor", undefined));
    }
    return box;
  }

  function build(theme: WorkTheme, sections: readonly Section[]): object[] {
    // The slot's box has gap 1, so sibling section boxes already have a blank line between them.
    return sections.map((section) => {
      const box = dom.createElement("box");
      dom.insertNode(box, titleText(dom, theme, section.title));
      for (const row of section.rows) dom.insertNode(box, rowNode(theme, row));
      return box;
    });
  }

  /** Reads work.state once when a session is first shown; the 30 s timer keeps it fresh after that. */
  function watch(current: string) {
    if (lastPolled.has(current)) return;
    lastPolled.add(current);
    void poll(current);
  }

  /** needs_user items of the shown session's native descendants: clicking one opens that session. */
  function descendantNeeds(sessionID: string): NeedEntry[] {
    const family = context.data.session.family?.(sessionID) ?? [];
    const out: NeedEntry[] = [];
    for (const id of family) {
      if (id === sessionID) continue;
      const record = recordOf(id);
      if (!record) continue;
      const source = context.data.session.get(id)?.title;
      for (const need of record.needs)
        out.push({
          key: `need:${id}:${need.id}`,
          title: source ? `${need.title} · ${source}` : need.title,
          created: need.created,
          action: { kind: "need", sessionID: id, needID: need.id, own: false },
        });
    }
    return out;
  }

  /** Returns true when a need appeared after this session's first drawn state. */
  function watchNeeds(
    current: string,
    record: WorkRecord | null,
    native: readonly NeedEntry[],
  ): boolean {
    // Only needs_user items sound the question alert: native permissions, forms and errors have
    // their own host prompts. Descendant needs carry a `need:` key.
    const ids = new Set<string>([
      ...(record?.needs ?? []).map((need) => need.id),
      ...native.filter((entry) => entry.action?.kind === "need").map((entry) => entry.key),
    ]);
    const before = mountedNeeds.get(current);
    if (!before) {
      mountedNeeds.set(current, ids);
      return false;
    }
    let added = false;
    for (const needID of ids)
      if (!before.has(needID)) {
        before.add(needID);
        added = true;
      }
    for (const needID of before) if (!ids.has(needID)) before.delete(needID);
    return added;
  }

  function view(sessionID: () => string) {
    let shownKey: string | undefined;
    let shownTheme: string | undefined;
    let nodes: object[] = [];
    return () => {
      const current = sessionID();
      if (current !== shownSession) {
        shownSession = current;
        sawFirst = false;
        watch(current);
      }
      const record = recordOf(current);
      const live = state.states[current] ?? null;
      // Reading the store's clock makes the 30 s tick redraw the ages.
      const clock = state.clock;
      const at = clock > 0 ? clock : now();
      const native = [
        ...nativeNeeds(context, current, errors, seen, at),
        ...descendantNeeds(current),
      ];
      const sections = workSections({
        sessionID: current,
        record,
        state: live,
        native,
        now: at,
      });
      const themeKey = themeTokenOf(context);
      const keyNow = JSON.stringify([
        sections.map(sectionText),
        live && live.gh !== "ok" ? GH_NOTE[live.gh] : null,
      ]);
      if (keyNow === shownKey && shownTheme === themeKey) return nodes;
      shownKey = keyNow;
      shownTheme = themeKey;
      if (watchNeeds(current, record, native) && sawFirst) attention(current, true);
      sawFirst = true;
      const theme = workTheme(context);
      nodes = build(theme, sections);
      const ghNote = live && live.gh !== "ok" ? GH_NOTE[live.gh] : undefined;
      if (ghNote) {
        const note = dom.createElement("text");
        dom.insertNode(note, span(dom, theme.muted, `● ${ghNote}`));
        nodes.push(note);
      }
      return nodes;
    };
  }

  return {
    view,
    /** The 30 s timer's work: bump the clock, then poll work.state when the session has links or a repo. */
    tick,
    stop() {
      stopped = true;
      stopPolling();
      for (const stop of stopErrors) stop();
    },
  };
}
