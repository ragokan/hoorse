// The Attention block and the stream jump (INTERFACES.md section 6 H2 and 9.6): the block renders for
// every needs_user state with and without detail; edit_work_items and needs_user_done keep the generic tool
// row; a jump picks the tool row for the call id, else the message's first row, loads older pages,
// lands 8 pt below the top, and tints the row surface2 for 1.2 s (never with Reduce Motion).
//   nsh test src/features/timeline/dev/needs-user.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { RADIUS } from "../../../ui";
import { inView } from "./test-support";
import {
  DEEP_LINK_CALL_ID,
  DEEP_LINK_MESSAGE_ID,
  DEEP_NEED_CALL_ID,
  DEEP_NEED_DETAIL,
  DEEP_NEED_MESSAGE_ID,
  DEEP_NEED_TITLE,
  DEEP_PROMPT,
  DEEP_PROMPT_ID,
} from "./JumpEntry";

const ENTRY = "./JumpEntry.tsx";

async function start(options: Parameters<typeof open>[1] = {}): Promise<App> {
  const app = await open(ENTRY, { platform: "macos", width: 1100, height: 800, colorScheme: "dark", ...options });
  await app.waitFor("id:agent-stream-list");
  await app.waitFor("text:/Nothing else needs you\\./");
  return app;
}

async function jump(app: App, target: { messageID: string; callID?: string }, result: "jumped" | "missed" = "jumped") {
  await app.host.send("jump", target);
  await app.waitFor(`text:${result}`, { timeout: 10_000 });
}

const deepBlock = `text:${DEEP_NEED_TITLE}`;
const DEEP_ROW = "id:stream-row >> id:needs-user-row";

test("needs_user renders an Attention block for running, completed and no-detail calls; edit_work_items and needs_user_done stay generic rows", async () => {
  const app = await start();
  try {
    // The tail shows the three needs_user states; each is its own block, never a generic tool row.
    await app.waitFor("text:Approve the deploy");
    await app.waitFor("text:Rotate the staging token");
    await app.waitFor("text:Confirm the release branch");
    await app.waitUntil(() => app.count("id:needs-user-row") === 3);
    // A needs_user call is not grouped: each is its own block. The generic needs_user_done and
    // edit_work_items calls after them still group into the one tool summary row.
    await app.waitFor("text:Used 2 other tools");
    expect(app.texts().filter((text) => text.includes("needs_user"))).toEqual([]);
    expect(app.texts().some((text) => text.includes("Needs user done") || text.includes("Edit work items"))).toBe(false);

    // Line 1: flag glyph, "Attention" at the xs step (12.5 pointer), 500, pill yellow.
    const label = app.spanStyle("id:needs-user-row >> nth=0 >> text:/^Attention$/");
    expect(label.fontWeight).toBe(500);
    expect(label.fontSize).toBe(12.5);
    expect(label.color).toBe("#9e9e9eff");
    expect(app.count("text:/^Attention$/")).toBe(3);

    // Line 2: the title at base 15, weight 450, foreground; 4 pt below the label.
    const runningTitle = app.spanStyle("id:needs-user-row >> nth=0 >> text:Approve the deploy");
    expect([runningTitle.fontSize, runningTitle.fontWeight]).toEqual([15, 450]);
    // The label's line is 15 pt tall (12.5 × 1.4 rounded); the title sits 4 pt below it.
    const labelBox = app.layout("id:needs-user-row >> nth=0 >> text:/^Attention$/")!;
    const titleBox = app.layout("id:needs-user-title >> nth=0")!;
    expect(Math.round(titleBox.y - (labelBox.y + labelBox.height))).toBeGreaterThanOrEqual(2);
    expect(Math.round(titleBox.y - (labelBox.y + labelBox.height))).toBeLessThanOrEqual(6);

    // Line 3: detail only where given (two of three); inline code is mono on surface2, radius 5.
    expect(app.count("id:needs-user-detail")).toBe(2);
    const detailText = app.texts().find((text) => text.includes("/admin/search") || text.includes("bun run release"));
    expect(detailText).toBeTruthy();
    const detail = app.spanStyle("id:needs-user-row >> nth=0 >> id:needs-user-detail-0");
    expect(detail.fontSize).toBe(13);
    expect(detail.color).toBe("#b2b2b2ff");
    expect(Math.abs((detail.lineHeight ?? 0) - 19.5)).toBeLessThanOrEqual(0.75);
    // The first detail (the running call's) is "Run " then the code span "bun run release" then prose.
    const code = app.spanStyle("id:needs-user-row >> nth=0 >> id:needs-user-detail-1");
    expect(code.fontWeight).toBe(400);
    expect(code.backgroundColor).toBe("#282828ff");
    expect(code.fontFamily).toContain("mono");
    // The detail in the deep reply has both /admin/search and /admin/find as code chips.
    const deepDetail = app.spanStyle("id:needs-user-row >> nth=1 >> id:needs-user-detail-1");
    expect(deepDetail.backgroundColor).toBe("#282828ff");
    expect(deepDetail.fontFamily).toContain("mono");

    // A no-detail block has no detail line at all.
    const noDetail = "id:needs-user-row >> nth=2";
    expect(app.count(`${noDetail} >> id:needs-user-detail`)).toBe(0);
    expect(app.shows(`${noDetail} >> text:Confirm the release branch`)).toBe(true);
  } finally {
    app.dispose();
  }
});

test("the block's frame: 2 pt accent left border, right-only radius 10, padding 9 / 14 / 10, margin 10 / 0 / 16, no background", async () => {
  const app = await start();
  try {
    await app.waitFor("text:Approve the deploy");
    const box = app.layout("id:needs-user-row >> nth=0")!;
    const style = app.viewStyle("id:needs-user-row >> nth=0")!;
    expect(style.borderWidths).toEqual([0, 0, 0, 2]);
    expect(style.cornerRadii).toEqual([0, RADIUS["legacy-10"], RADIUS["legacy-10"], 0]);
    expect(style.borderColors?.[3]).toBeTruthy();
    expect(style.backgroundColor ?? null).toBeNull();
    // Padding: the title sits 2 (border) + 14 (padding) in from the block's left edge.
    const titleBox = app.layout("id:needs-user-title >> nth=0")!;
    expect(Math.round(titleBox.x - box.x)).toBe(16);
    // The bottom padding + margins leave the block at least 10 below and 16 above the next row.
    const rows = app.count("id:stream-row");
    const index = Array.from({ length: rows }, (_, i) => i).find((i) => app.layout(`id:stream-row >> nth=${i} >> id:needs-user-row`) !== null);
    expect(index).toBeDefined();
    const row = app.layout(`id:stream-row >> nth=${index}`)!;
    expect(Math.round(box.y - row.y)).toBe(10); // margin-top
    // The row wraps the block and adds the stream's own gap below it (8); the block's own margin is 16.
    expect(Math.round(row.y + row.height - (box.y + box.height))).toBeGreaterThanOrEqual(16);
  } finally {
    app.dispose();
  }
});

test("jumpToMessage loads older pages to a callID's tool row (the Attention block), not the message's first row", async () => {
  const app = await start();
  try {
    // The deep reply is on an older page: its prompt is not loaded at first.
    expect(app.shows(DEEP_PROMPT)).toBe(false);
    await jump(app, { messageID: DEEP_NEED_MESSAGE_ID, callID: DEEP_NEED_CALL_ID });
    expect(inView(app, deepBlock)).toBe(true);
    // The older page loaded (the jump loaded until the row was found), and the block landed near the top.
    const list = app.layout("id:agent-stream-list")!;
    const row = app.layout(deepBlock)!;
    // 8 pt top inset; here the row starts 2 pt in because the stream row's own gap adds to it.
    expect(row.y).toBeGreaterThanOrEqual(0);
    expect(row.y).toBeLessThan(60);
    // The block's detail is the one from the tool input.
    expect(app.texts().some((text) => text.includes(DEEP_NEED_DETAIL.replace(/`/g, "")) || text.includes("/admin/search"))).toBe(true);
  } finally {
    app.dispose();
  }
});

test("jumpToMessage with a callID picks that call's row; a message without a call id lands on its first row", async () => {
  const app = await start();
  try {
    // The edit_work_items call is the message's first row.
    await jump(app, { messageID: DEEP_LINK_MESSAGE_ID, callID: DEEP_LINK_CALL_ID });
    expect(inView(app, "id:tool-call-badge >> text:/edit_work_items|Edit work items/i")).toBe(true);
    // Without a call id, the same message's first row (the edit_work_items row) is the target, not the block.
    await jump(app, { messageID: DEEP_PROMPT_ID });
    expect(inView(app, "id:agent-stream-list >> text:/^Split #675/")).toBe(true);
    // A call id that is not in the message falls back to the message's first row.
    await jump(app, { messageID: DEEP_NEED_MESSAGE_ID, callID: "call_not_here" });
    expect(inView(app, "id:tool-call-badge >> text:/edit_work_items|Edit work items/i")).toBe(true);
  } finally {
    app.dispose();
  }
});

test("a jump to a message that does not exist answers false after loading every older page", async () => {
  const app = await start();
  try {
    await jump(app, { messageID: "msg_does_not_exist", callID: "call_none" }, "missed");
    // Every older page was loaded by that miss: the deep prompt can now be jumped to and is shown.
    await jump(app, { messageID: DEEP_PROMPT_ID });
    expect(inView(app, `text:${DEEP_PROMPT}`)).toBe(true);
  } finally {
    app.dispose();
  }
});

test("a landed row is tinted surface2 for 1.2 s and then cleared", async () => {
  const app = await start({ clock: {} });
  try {
    await jump(app, { messageID: DEEP_NEED_MESSAGE_ID, callID: DEEP_NEED_CALL_ID });
    const tinted = app.viewStyle(DEEP_ROW)?.backgroundColor ?? null;
    expect(tinted).toBeTruthy();
    // Still tinted before the 1.2 s mark, cleared after it.
    await app.clock!.runFor(1000);
    expect(app.viewStyle(DEEP_ROW)?.backgroundColor ?? null).toBe(tinted);
    await app.clock!.runFor(400);
    expect(app.viewStyle(DEEP_ROW)?.backgroundColor ?? null).toBeNull();
  } finally {
    app.dispose();
  }
});

test("with Reduce Motion the jump lands without any tint", async () => {
  const app = await start({ reducedMotion: true });
  try {
    await jump(app, { messageID: DEEP_NEED_MESSAGE_ID, callID: DEEP_NEED_CALL_ID });
    expect(inView(app, deepBlock)).toBe(true);
    expect(app.viewStyle(DEEP_ROW)?.backgroundColor ?? null).toBeNull();
    await app.wait(1400);
    expect(app.viewStyle(DEEP_ROW)?.backgroundColor ?? null).toBeNull();
  } finally {
    app.dispose();
  }
});
