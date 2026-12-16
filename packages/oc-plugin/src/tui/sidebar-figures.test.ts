import { expect, test } from "bun:test";
import {
  cliPluginEntries,
  contextFigures,
  contextSectionDisabled,
  formatUsd,
  openCodeSource,
  orderSources,
  poolTone,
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

test("percent rows round and take the tone of the percent used, dollar rows keep cents under ten, and the columns line up", () => {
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
        { lead: "7d ", text: "%91", tail: "", tone: "strong" },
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
  expect([9.494, 9.5, 133.8, 1234.5].map(formatUsd)).toEqual(["$9.49", "$10", "$134", "$1,235"]);
});

test("the tone is the percent used, rounded: grey under 60, warning 60 to 85, bolder 86 to 99, danger at 100", () => {
  expect(
    [0, 59, 59.4, 59.5, 60, 85, 85.4, 85.5, 86, 99, 99.4, 99.5, 100, 130].map(usageTone),
  ).toEqual([
    "default", // 0
    "default", // 59
    "default", // 59.4 rounds to 59
    "warning", // 59.5 rounds to 60
    "warning", // 60
    "warning", // 85
    "warning", // 85.4 rounds to 85
    "strong", // 85.5 rounds to 86
    "strong", // 86
    "strong", // 99
    "strong", // 99.4 rounds to 99
    "danger", // 99.5 rounds to 100
    "danger", // 100
    "danger", // over 100
  ]);
  expect(usageTone(null)).toBe("default");
  expect(usageTone(Number.NaN)).toBe("default");
});

test("a figure's tone follows the percent used, so a window shown as percent left reads the used amount", () => {
  // 8% left is 92% used, and 40% left is 60% used.
  expect([100 - 8, 100 - 40].map(usageTone)).toEqual(["strong", "warning"]);
  // The Usage figures show the percent used, so the text and its tone read the same amount.
  const [row] = usageRows([
    {
      id: "opendesign",
      label: "OpenDesign",
      unit: "percent",
      windows: [{ label: "5h", value: 92 }],
    },
  ]);
  expect(row!.windows[0]).toMatchObject({ text: "%92", tone: "strong" });
});

test("a limited OpenCode Go meter reads as full, so it is danger whatever its percent", () => {
  const source = openCodeSource({
    data: {
      go: { rolling: { percent: 12, limited: true }, weekly: { percent: 40, limited: false } },
    },
  });
  const [row] = usageRows([source!]);
  expect(row!.windows.map((window) => [window.text, window.tone])).toEqual([
    ["%100", "danger"],
    ["%40", "default"],
  ]);
});

test("the Claude pool's tone: no eligible account is danger, and an ineligible one under 60% warns", () => {
  expect(poolTone(10, { accounts: 2, eligible: 0 })).toBe("danger");
  expect(poolTone(null, { accounts: 2, eligible: 0 })).toBe("danger");
  expect(poolTone(10, { accounts: 2, eligible: 1 })).toBe("warning");
  // As the app: a window with no reading is grey, so a pool with an ineligible account still warns it.
  expect(poolTone(null, { accounts: 2, eligible: 1 })).toBe("warning");
  expect(poolTone(10, { accounts: 2, eligible: 2 })).toBe("default");
  expect(poolTone(70, { accounts: 2, eligible: 2 })).toBe("warning");
  expect(poolTone(92, { accounts: 2, eligible: 1 })).toBe("strong");
  expect(poolTone(100, { accounts: 2, eligible: 2 })).toBe("danger");
  const [row] = usageRows([
    {
      id: "claude",
      label: "Claude",
      unit: "percent",
      pool: { accounts: 2, eligible: 0 },
      windows: [
        { label: "5h", value: 29 },
        { label: "7d", value: 80 },
      ],
    },
  ]);
  expect(row!.windows.map((window) => window.tone)).toEqual(["danger", "danger"]);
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
