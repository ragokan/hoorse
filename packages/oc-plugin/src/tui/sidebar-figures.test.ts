import { expect, test } from "bun:test";
import {
  cliPluginEntries,
  contextFigures,
  contextSectionDisabled,
  formatUsd,
  openCodeSource,
  orderSources,
  usageRows,
  usageTone,
  type ContextMessage,
  type SidebarSource,
  type UsageRow,
} from "./sidebar-figures";

const tokens = (input: number) => ({
  input,
  output: 10,
  reasoning: 0,
  cache: { read: 0, write: 0 },
});
const assistant = (id: string, input: number, providerID = "p"): ContextMessage => ({
  id,
  type: "assistant",
  tokens: tokens(input),
  model: { providerID, id: "m" },
});
const models = [{ providerID: "p", id: "m", limit: { context: 1000 } }];

test("Context counts the last assistant message after a compaction and before a revert", () => {
  const messages: ContextMessage[] = [
    assistant("a1", 90),
    { id: "c1", type: "compaction", status: "completed" },
    { id: "u1", type: "user" },
    assistant("a2", 190),
    { id: "u2", type: "user" },
    assistant("a3", 490),
  ];
  expect(contextFigures(messages, models, undefined)).toEqual({ tokens: 500, percent: 50 });
  expect(contextFigures(messages, models, "u2")).toEqual({ tokens: 200, percent: 20 });
  // Nothing since the compaction, and a revert that is not in the list, read as none.
  expect(contextFigures(messages, models, "u1")).toBeUndefined();
  expect(contextFigures(messages, models, "gone")).toBeUndefined();
  expect(contextFigures([assistant("a", 90, "other")], models, undefined)).toEqual({
    tokens: 100,
    percent: undefined,
  });
  expect(contextFigures([assistant("a", -10)], models, undefined)).toBeUndefined();
});

const line = (row: UsageRow) =>
  row.label + row.windows.map((window) => window.lead + window.text + window.tail).join(" / ");

test("OpenCode Go reads its 5-hour and weekly meters, a limited one as full, between Claude and OpenDesign", () => {
  const meter = (percent: number, limited = false) => ({ percent, limited });
  expect(openCodeSource({ data: null })).toBeNull();
  expect(openCodeSource({ data: {} })).toBeNull();
  const go = openCodeSource({ data: { go: { rolling: meter(12.5), weekly: meter(64, true) } } });
  expect(go).toEqual({
    id: "opencode",
    label: "OpenCode",
    unit: "percent",
    windows: [
      { label: "5h", value: 12.5 },
      { label: "7d", value: 100 },
    ],
  });
  const source = (id: SidebarSource["id"]): SidebarSource => ({
    id,
    label: id,
    unit: "percent",
    windows: [],
  });
  const mixed = [source("opendesign"), source("azure"), go!, source("claude")];
  expect(orderSources(mixed).map((s) => s.id)).toEqual([
    "claude",
    "opencode",
    "opendesign",
    "azure",
  ]);
});

test("percent rows round and warn from 70%, dollar rows keep cents under ten, and the columns line up", () => {
  const rows = usageRows([
    {
      id: "claude",
      label: "Claude",
      unit: "percent",
      windows: [
        { label: "5h", value: 29.4 },
        { label: "7d", value: 91 },
      ],
    },
    {
      id: "azure",
      label: "Azure",
      unit: "usd",
      windows: [
        { label: "1d", value: 0.14 },
        { label: "7d", value: null },
      ],
    },
  ]);
  expect(rows).toEqual([
    {
      label: "Claude ",
      windows: [
        { lead: "5h ", text: "%29", tail: "  ", tone: "default" },
        { lead: "7d ", text: "%91", tail: "", tone: "danger" },
      ],
    },
    {
      label: "Azure  ",
      windows: [
        { lead: "1d ", text: "$0.14", tail: "", tone: "default" },
        { lead: "7d ", text: "$–", tail: "", tone: "default" },
      ],
    },
  ]);
  // Figures start in one column, and the dividers fall in one column after the widest figure.
  expect(rows.map(line)).toEqual(["Claude 5h %29   / 7d %91", "Azure  1d $0.14 / 7d $–"]);
  const unknown = usageRows([
    {
      id: "opendesign",
      label: "OpenDesign",
      unit: "percent",
      windows: [{ label: "5h", value: null }],
    },
  ]);
  expect(unknown[0]!.windows[0]!.text).toBe("%–");
  expect([null, 69.9, 70, 90, 90.1].map(usageTone)).toEqual([
    "default",
    "default",
    "warning",
    "warning",
    "danger",
  ]);
  expect([9.494, 9.5, 133.8, 1234.5].map(formatUsd)).toEqual(["$9.49", "$10", "$134", "$1,235"]);
});

test("cli.json's plugin list turns the built-in Context section off as OpenCode reads it", () => {
  expect(contextSectionDisabled(["-opencode.sidebar.context"])).toBe(true);
  expect(contextSectionDisabled([{ package: "-opencode.sidebar.context" }])).toBe(true);
  expect(contextSectionDisabled(["-opencode.sidebar.*"])).toBe(true);
  expect(contextSectionDisabled(["-*"])).toBe(true);
  expect(contextSectionDisabled(["-opencode.sidebar.context", "opencode.sidebar.*"])).toBe(false);
  expect(contextSectionDisabled(["-opencode.notifications", "-opencode.sidebar.contexts"])).toBe(
    false,
  );
  expect(contextSectionDisabled([])).toBe(false);
});

test("the plugin list comes from OPENCODE_CLI_CONFIG_CONTENT, else from cli.json", () => {
  const read: string[] = [];
  const file = (text: string | undefined) => (path: string) => {
    read.push(path);
    return text;
  };
  const jsonc = `{\n  // turned off\n  "plugins": ["-opencode.sidebar.context",],\n}`;
  expect(cliPluginEntries({ XDG_CONFIG_HOME: "/xdg" }, file(jsonc))).toEqual([
    "-opencode.sidebar.context",
  ]);
  expect(read).toEqual(["/xdg/opencode/cli.json"]);
  expect(
    cliPluginEntries({ OPENCODE_CLI_CONFIG_CONTENT: `{"plugins":["x"]}` }, file(jsonc)),
  ).toEqual(["x"]);
  expect(cliPluginEntries({}, file(undefined))).toEqual([]);
  expect(cliPluginEntries({}, file(`{"theme":{}}`))).toEqual([]);
});
