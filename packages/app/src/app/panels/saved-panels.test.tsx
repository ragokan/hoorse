// loadSidePanels: a saved record it can read restores every folder's panel and the width; a
// malformed one, even in one folder's panel, is discarded whole. No folder keeps its panel, the width is the
// default, and the key is removed.
//   nsh test src/app/panels/saved-panels.test.tsx
import { expect, open, test, type App } from "nsh/test";
import { SIDE_PANEL_DEFAULT_WIDTH } from "../constants";

const KEY = "@hoorse:app/side-panel";
const A = "local\u0000/work/a\u0000";
const B = "local\u0000/work/b\u0000";
const EMPTY = "-/files/false";

const fileTab = (id: string) => ({ id, target: { kind: "file", path: `src/${id}.ts` } });
const panel = (tabs: unknown[], extra: Record<string, unknown> = {}) => ({
  tabs,
  activeTabId: "files",
  previewTabId: null,
  open: true,
  ...extra,
});
const readable = panel([fileTab("t1")], { activeTabId: "t1" });

/** Opens the reader over `saved` (a value to store as JSON, or the raw text) and returns what it read. */
async function restore(saved: unknown, raw = false): Promise<{ app: App; read: string }> {
  const app = await open("../testing/saved-panels-app.tsx", {
    platform: "macos",
    width: 800,
    height: 400,
    storage: { [KEY]: raw ? (saved as string) : JSON.stringify(saved) },
  });
  await app.waitUntil(() => app.texts().some((text) => text.startsWith("a:")));
  return { app, read: app.texts().find((text) => text.startsWith("a:"))! };
}

test("reads every folder's saved panel and the width", async () => {
  const { app, read } = await restore({
    version: 1,
    width: 412,
    // An older build kept a state per tab and for Files: it is passed over.
    panels: { [A]: panel([{ ...fileTab("t1"), state: { sort: "name" } }], { activeTabId: "t1", fixedTabStates: { files: {} } }), [B]: panel([], { open: false }) },
  });
  expect(read).toBe(`a:t1/t1/true b:${EMPTY} width:412`);
  expect(app.storage()[KEY]).toBeDefined();
});

test("discards every saved panel when one folder's panel is malformed, and removes the key", async () => {
  const { app, read } = await restore({ version: 1, width: 412, panels: { [A]: readable, [B]: { ...panel([]), tabs: "x" } } });
  expect(read).toBe(`a:${EMPTY} b:${EMPTY} width:${SIDE_PANEL_DEFAULT_WIDTH}`);
  await app.waitUntil(() => app.storage()[KEY] === undefined);
});

const sessionRead = (app: App) => app.texts().find((text) => text.startsWith("s:"));
const SESSION_KEY = `${A}ses_s`;

test("a saved session panel stays that session's, apart from its folder screen's", async () => {
  const { app, read } = await restore({
    version: 1,
    width: 412,
    panels: { [A]: panel([fileTab("t1")], { activeTabId: "t1" }), [SESSION_KEY]: panel([fileTab("t2")], { activeTabId: "t2" }) },
  });
  expect(read).toBe(`a:t1/t1/true b:${EMPTY} width:412`);
  expect(sessionRead(app)).toBe("s:t2/t2/true");
});

const malformed: [string, unknown, boolean?][] = [
  ["a record without a width", { version: 1, panels: { [A]: readable } }],
  ["a width that is text", { version: 1, width: "412", panels: { [A]: readable } }],
  ["a record without panels", { version: 1, width: 412 }],
  ["a panel record that is an array", { version: 1, width: 412, panels: [readable] }],
  ["a panel that is an array", { version: 1, width: 412, panels: { [A]: readable, [B]: [] } }],
  ["a panel without an open flag", { version: 1, width: 412, panels: { [A]: readable, [B]: { tabs: [], activeTabId: "files", previewTabId: null } } }],
  ["a panel without an active tab", { version: 1, width: 412, panels: { [A]: readable, [B]: { tabs: [], previewTabId: null, open: true } } }],
  ["a preview tab that is a number", { version: 1, width: 412, panels: { [A]: readable, [B]: panel([], { previewTabId: 3 }) } }],
  ["a tab that is text", { version: 1, width: 412, panels: { [A]: readable, [B]: panel(["x"]) } }],
  ["a tab that is an array", { version: 1, width: 412, panels: { [A]: readable, [B]: panel([[1]]) } }],
  ["a record that is an array", [{ version: 1, width: 412, panels: { [A]: readable } }]],
  ["text that is not JSON", "{\"version\":1,", true],
];

for (const [name, saved, raw] of malformed) {
  test(`reads ${name} as no saved panel and removes the key`, async () => {
    const { app, read } = await restore(saved, raw);
    expect(read).toBe(`a:${EMPTY} b:${EMPTY} width:${SIDE_PANEL_DEFAULT_WIDTH}`);
    await app.waitUntil(() => app.storage()[KEY] === undefined);
  });
}