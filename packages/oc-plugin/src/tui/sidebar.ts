import type { Plugin } from "@opencode/plugin/tui";
import { UsageSidebarRpc, type UsageSource } from "../usage-sidebar/rpc";
import {
  openCodeSource,
  orderSources,
  usageRows,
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
function isSource(value: unknown): value is UsageSource {
  return (
    typeof value === "object" &&
    value !== null &&
    "id" in value &&
    (value.id === "claude" || value.id === "opendesign" || value.id === "openkodo") &&
    "label" in value &&
    "windows" in value
  );
}

/**
 * The sidebar's Usage section and the Work sections. Usage is Hoorse's usage figures (Claude pool,
 * OpenDesign, OpenKodo) from `usage.sidebar.get` and OpenCode Go's from `experimental.usage.limits`, each read
 * every minute and kept through a failed read. The Work sections go before OpenCode's own sections
 * (a prepend claim) and Usage after them (an append claim); Context is OpenCode's own.
 */
export function registerUsageSidebar(
  context: Plugin.Context,
  dom: Dom,
  options: { every?: Every; work?: WorkSidebarOptions } = {},
) {
  const [usage, setUsage] = context.storage.memory("usage-sidebar", {
    initial: { sources: [], opencode: null },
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
   * The Usage claim's contents. Solid re-runs the accessor when a figure it read changes; the nodes
   * are built again only when what they show changed.
   */
  function usageView() {
    let shown: string | undefined;
    let theme: unknown;
    let nodes: object[] = [];
    return () => {
      const rows = usageRows(
        orderSources(usage.opencode ? [...usage.sources, usage.opencode] : usage.sources),
      );
      const key = JSON.stringify(rows);
      if (key === shown && theme === context.theme) return nodes;
      shown = key;
      theme = context.theme;
      nodes = [usageSection(rows)].filter((node) => node != null);
      return nodes;
    };
  }

  const work = createWorkSidebar(context, dom, options.work);

  const claims = [
    context.ui.slot({
      prepend: "sidebar.content",
      render: (input: { sessionID: string }) => work.view(() => input.sessionID),
    }),
    context.ui.slot({ append: "sidebar.content", render: usageView }),
  ];
  return () => {
    stopped = true;
    stopPolling();
    work.stop();
    for (const remove of claims) remove();
  };
}
