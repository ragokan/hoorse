import { readFileSync } from "node:fs";
import type { Plugin } from "@opencode/plugin/tui";
import { UsageSidebarRpc, type UsageSource } from "../usage-sidebar/rpc";
import {
  cliPluginEntries,
  contextFigures,
  contextSectionDisabled,
  openCodeSource,
  orderSources,
  usageRows,
  type ContextFigures,
  type SidebarSource,
  type Tone,
  type UsageRow,
} from "./sidebar-figures";
import { createWorkSidebar, every, span, type Every, type WorkSidebarOptions } from "./work";

/** The universal renderer's node functions: OpenTUI's in the TUI, a plain tree in tests. */
export interface Dom {
  createElement(tag: string): object;
  createTextNode(value: string): object;
  insertNode(parent: object, node: object): void;
  setProp(node: object, name: string, value: unknown): unknown;
}

const POLL_MS = 60_000;
type Location = NonNullable<Plugin.Context["location"]>;
/** The figures the sidebars share: `usage.sidebar.get`'s sources and OpenCode Go's, read apart. */
interface Usage {
  sources: UsageSource[];
  opencode?: SidebarSource | null;
}
/** A session's tokens summed; it grows with every step, so a change of it marks one. */
const tokenTotal = (
  tokens:
    | { input: number; output: number; reasoning: number; cache: { read: number; write: number } }
    | undefined,
) =>
  tokens
    ? tokens.input + tokens.output + tokens.reasoning + tokens.cache.read + tokens.cache.write
    : 0;
const USD = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

function readText(path: string) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

function isSource(value: unknown): value is UsageSource {
  return (
    typeof value === "object" &&
    value !== null &&
    "id" in value &&
    (value.id === "claude" || value.id === "opendesign") &&
    "label" in value &&
    "windows" in value
  );
}

/**
 * The sidebar's Usage section: Hoorse's usage figures (Claude pool, OpenDesign) from
 * `usage.sidebar.get` and OpenCode Go's from `experimental.usage.limits`, each read every minute
 * and kept through a failed read. OpenCode places plugin claims after its own sections, so
 * when `cli.json` turns off `opencode.sidebar.context`, this draws Context itself, then Usage, first
 * in the sidebar; otherwise Usage goes after the built-in sections. Each sidebar decides when it
 * mounts.
 */
export function registerUsageSidebar(
  context: Plugin.Context,
  dom: Dom,
  options: { contextReplaced?: () => boolean; every?: Every; work?: WorkSidebarOptions } = {},
) {
  const contextReplaced =
    options.contextReplaced ??
    (() => contextSectionDisabled(cliPluginEntries(process.env, readText)));
  const [usage, setUsage] = context.storage.memory("usage-sidebar", {
    initial: { sources: [], opencode: null } as Usage,
  });
  let stopped = false;
  // Each read keeps the last figures until the server answers again.
  async function pollSidebar(location: Location) {
    try {
      const rpc = context.client.rpc(UsageSidebarRpc);
      const answer: unknown = await rpc["usage.sidebar.get"]({}, { location });
      const sources =
        typeof answer === "object" && answer !== null && "sources" in answer ? answer.sources : [];
      if (!stopped && Array.isArray(sources))
        setUsage((draft: Usage) => {
          draft.sources = sources.filter(isSource);
        });
    } catch {}
  }
  async function pollOpenCode(location: Location) {
    try {
      const limits = await context.client.experimental.usage.limits({ location });
      if (!stopped)
        setUsage((draft: Usage) => {
          draft.opencode = openCodeSource(limits);
        });
    } catch {}
  }
  // Each session's figures from OpenCode's `contextUsage`, read again only when a step has moved the
  // session's token total (idle sessions make no call); a failed read keeps the last figures.
  const [contextFigureStore, setContextFigures] = context.storage.memory("context-figures", {
    initial: {} as Record<string, ContextFigures | null>,
  });
  const requested = new Map<string, number>();
  async function readContext(sessionID: string, spent: number) {
    if (requested.get(sessionID) === spent) return;
    requested.set(sessionID, spent);
    try {
      const answer = await context.client.experimental.session.contextUsage({ sessionID });
      if (stopped || requested.get(sessionID) !== spent) return;
      setContextFigures((draft: Record<string, ContextFigures | null>) => {
        draft[sessionID] = contextFigures(answer) ?? null;
      });
    } catch {}
  }
  async function poll() {
    const location = context.location ?? context.data.location.default();
    await Promise.all([pollSidebar(location), pollOpenCode(location)]);
  }
  void poll();
  const stopPolling = (options.every ?? every)(poll, POLL_MS);

  const text = (fg: unknown, ...children: (object | string)[]) => {
    const node = dom.createElement("text");
    dom.setProp(node, "fg", fg);
    for (const child of children)
      dom.insertNode(node, typeof child === "string" ? dom.createTextNode(child) : child);
    return node;
  };
  const bold = (child: object | string) => {
    const node = dom.createElement("b");
    dom.insertNode(node, typeof child === "string" ? dom.createTextNode(child) : child);
    return node;
  };
  const section = (title: string, lines: object[]) => {
    const box = dom.createElement("box");
    dom.insertNode(box, text(context.theme.text.base, bold(title)));
    for (const line of lines) dom.insertNode(box, line);
    return box;
  };

  /** Context as the built-in section draws it: tokens, percent of the window, cache hit and spend. */
  function contextSection(sessionID: string) {
    const session = context.data.session.get(sessionID);
    void readContext(sessionID, tokenTotal(session?.tokens));
    const figures = contextFigureStore[sessionID] ?? undefined;
    const cost = context.data.session.cost(sessionID);
    if (!figures && !(cost > 0)) return null;
    const muted = context.theme.text.muted;
    const lines: string[] = [];
    if (figures) lines.push(`${figures.tokens.toLocaleString()} tokens`);
    if (figures?.percent !== undefined) lines.push(`${figures.percent}% used`);
    if (figures?.cacheHitPercent !== undefined)
      lines.push(
        figures.coldStart ? "cold start · 0% cached" : `${figures.cacheHitPercent}% cached`,
      );
    if (cost > 0) {
      lines.push(`${USD.format(cost)} spent`);
      // A root's `cost` is its whole family's; what its own messages did not spend, its subagents did.
      const subagents = session && !session.parentID ? cost - session.cost : 0;
      if (subagents > 0) lines.push(`${USD.format(subagents)} subagents`);
    }
    return {
      key: lines.join("\n"),
      build: () =>
        section(
          "Context",
          lines.map((line) => text(muted, line)),
        ),
    };
  }

  function usageSection(rows: readonly UsageRow[]) {
    if (!rows.length) return null;
    const { muted } = context.theme.text;
    const warning = context.theme.text.feedback.warning.base;
    // The theme has no stronger orange: the bolder tone (86 to 99%) is the warning colour, in bold.
    const tones: Record<Tone, unknown> = {
      default: muted,
      warning,
      strong: warning,
      danger: context.theme.text.feedback.error.base,
    };
    const lines = rows.map((row) => {
      const parts: (object | string)[] = [row.label];
      row.windows.forEach((window, index) => {
        const figure = span(dom, tones[window.tone], window.text);
        parts.push(
          `${index ? " / " : ""}${window.lead}`,
          window.tone === "strong" ? bold(figure) : figure,
        );
        if (window.tail) parts.push(window.tail);
      });
      return text(muted, ...parts);
    });
    return section("Usage", lines);
  }

  /**
   * One claim's contents. Solid re-runs the accessor when a figure it read changes; the nodes are
   * built again only when what they show changed, so a streaming reply costs no new nodes.
   */
  function view(sessionID: () => string, parts: { context?: boolean; usage?: boolean }) {
    let shown: string | undefined;
    let theme: unknown;
    let nodes: object[] = [];
    return () => {
      const drawn = parts.context ? contextSection(sessionID()) : null;
      const rows = parts.usage
        ? usageRows(
            orderSources(usage.opencode ? [...usage.sources, usage.opencode] : usage.sources),
          )
        : [];
      const key = JSON.stringify([drawn?.key ?? null, rows]);
      if (key === shown && theme === context.theme) return nodes;
      shown = key;
      theme = context.theme;
      nodes = [drawn?.build(), parts.usage ? usageSection(rows) : null].filter(
        (node) => node != null,
      );
      return nodes;
    };
  }

  const work = createWorkSidebar(context, dom, options.work);

  /**
   * One prepend claim always draws the Work sections between Context (when the built-in is off)
   * and Usage (when the built-in is off): Context, Attention, Links, Repository, Usage. Each part
   * is an accessor merged into one list so Solid tracks every figure, record and state it reads.
   */
  function topView(input: { sessionID: string }) {
    const workView = work.view(() => input.sessionID);
    const contextOff = contextReplaced();
    const contextView = contextOff ? view(() => input.sessionID, { context: true }) : null;
    const usageView = contextOff ? view(() => input.sessionID, { usage: true }) : null;
    // Each part returns the same node array while its own text holds; the merged list is new only
    // then, so Solid keeps the existing children when nothing drawn changed.
    let last:
      | { contextNodes: object[]; workNodes: object[]; usageNodes: object[]; merged: object[] }
      | undefined;
    return () => {
      const contextNodes = contextView ? contextView() : [];
      const workNodes = workView();
      const usageNodes = usageView ? usageView() : [];
      if (
        last &&
        last.contextNodes === contextNodes &&
        last.workNodes === workNodes &&
        last.usageNodes === usageNodes
      )
        return last.merged;
      const merged = [...contextNodes, ...workNodes, ...usageNodes];
      last = { contextNodes, workNodes, usageNodes, merged };
      return merged;
    };
  }

  const claims = [
    context.ui.slot({
      prepend: "sidebar.content",
      render: (input: { sessionID: string }) => topView(input),
    }),
    context.ui.slot({
      append: "sidebar.content",
      render: (input: { sessionID: string }) =>
        contextReplaced() ? null : view(() => input.sessionID, { usage: true }),
    }),
  ];
  return () => {
    stopped = true;
    stopPolling();
    work.stop();
    for (const remove of claims) remove();
  };
}
