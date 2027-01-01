// Dev fixture for the older-page scroll anchor sweep (older-page-anchor.test.tsx): a long chat whose rows have
// unique text markers, mixed heights, tool cards and groups, code blocks and screenshots, so a test can name the
// row it is watching across an older-page prepend.
import type { App, LayoutTreeNode } from "nsh/test";
import type { AssistantContent, AssistantMessage, MessageInfo, ToolState } from "../../../core";
import { gradientPng } from "../../timeline/dev/png";

const MIN = 60_000;
const MODEL = { providerID: "anthropic", id: "claude-sonnet-5-5" };
const WIDE = gradientPng(180, 100, [52, 84, 160], [140, 70, 170]);
const TALL = gradientPng(90, 160, [30, 120, 110], [200, 170, 60]);

// The ids a chat gets are the same for the same `now`: a relaunch of the app opens the same chat, and a kept reading place names its rows by id.
let idSeq = 0;
function messageID(at: number): string {
  const time = (BigInt(at) * 0x1000n + BigInt(++idSeq)).toString(16).padStart(12, "0");
  return `msg_${time}${String(idSeq).padStart(14, "0")}`;
}

/** The unique marker of turn `turn`'s row `kind` (U: prompt, A: reply, T<call>: tool call). */
export function olderPageMarker(turn: number, kind: string): string {
  return `PG-${String(turn).padStart(4, "0")}-${kind}`;
}

export interface MarkerRow {
  marker: string;
  turn: number;
  y: number;
  height: number;
}

export interface Sample {
  rows: MarkerRow[];
  /** The most blank space between two neighbouring mounted rows that lies inside the viewport, in pt (a row not bound). */
  hole: number;
  listHeight: number;
}

/** The mounted stream rows with a PG-####-X marker, top first, relative to the list's top; and any hole between rows.
 * One `layoutTree()` and one `texts()`: a `layout()` call per row places the whole tree again each time, and the sweeps
 * sample on every frame. */
export function sample(app: App): Sample {
  let list: LayoutTreeNode | undefined;
  const boxes: { y: number; height: number }[] = [];
  const walk = (node: LayoutTreeNode) => {
    if (node.testID === "agent-stream-list") list = node;
    if (node.testID === "stream-row" && !node.hidden) boxes.push({ y: node.frame.y, height: node.frame.height });
    node.children.forEach(walk);
  };
  app.layoutTree().forEach(walk);
  // texts() lists the rows in the same order as `nth=`, which runs top down.
  boxes.sort((a, b) => a.y - b.y);
  const texts = app.texts("id:stream-row");
  if (texts.length !== boxes.length) throw new Error(`stream rows: ${boxes.length} boxes and ${texts.length} texts`);
  const top = list?.frame.y ?? 0;
  const all = boxes.map((box, i) => ({ y: box.y - top, height: box.height, marker: texts[i]?.match(/PG-\d{4}-[A-Z0-9]+/)?.[0] ?? null }));
  const listHeight = list?.frame.height ?? 0;
  let hole = 0;
  for (let i = 1; i < all.length; i++) {
    const from = Math.max(all[i - 1]!.y + all[i - 1]!.height, 0);
    const to = Math.min(all[i]!.y, listHeight);
    hole = Math.max(hole, to - from);
  }
  const rows = all.filter((row) => row.marker !== null).map((row) => ({ marker: row.marker!, turn: Number(row.marker!.slice(3, 7)), y: row.y, height: row.height }));
  return { rows, hole, listHeight };
}

/** How far the newest row of a `turns`-turn chat ends below the list's bottom edge; undefined when it is not on screen. */
export function newestEnd(app: App, turns: number): number | undefined {
  const now = sample(app);
  const row = now.rows.find((r) => r.marker === olderPageMarker(turns - 1, "A"));
  return row && row.y + row.height - now.listHeight;
}

function text(value: string): AssistantContent {
  return { type: "text", text: value };
}

function reasoning(value: string): AssistantContent {
  return { type: "reasoning", text: value } as AssistantContent;
}

function tool(id: string, name: string, state: ToolState, at: number): AssistantContent {
  return {
    type: "tool",
    id,
    name,
    state,
    time: { created: at, ran: at + 200, completed: at + 1800 },
  };
}

function completed(input: Record<string, unknown>, output: string, content?: unknown[]): ToolState {
  return {
    status: "completed",
    input,
    content: content ?? [{ type: "text", text: output }],
    metadata: {},
  } as unknown as ToolState;
}

function user(at: number, body: string, files?: unknown[]): MessageInfo {
  return {
    id: messageID(at),
    type: "user",
    text: body,
    time: { created: at },
    ...(files ? { files } : {}),
  } as unknown as MessageInfo;
}

function assistant(at: number, content: AssistantContent[]): AssistantMessage {
  return {
    id: messageID(at),
    type: "assistant",
    agent: "build",
    model: MODEL,
    content,
    cost: 0.06,
    tokens: { input: 3800, output: 540, reasoning: 120, cache: { read: 21_000, write: 900 } },
    time: { created: at, firstToken: at + 800, completed: at + 40_000 },
    finish: "stop",
  } as unknown as AssistantMessage;
}

function idle(at: number): MessageInfo {
  return { id: messageID(at), type: "idle", outcome: "succeeded", time: { created: at } } as MessageInfo;
}

/** The chat's shape: plain turns, with runs of thinking and calls after each reply, or with a task list write after each run too. */
export type OlderPageShape = "plain" | "runs" | "todos";

/** Assistant messages of thinking and one call each after a turn's reply, in the "runs" and "todos" shapes. */
const RUN = 11;

const PARAGRAPH =
  "The dispatcher now applies full jitter to each retry, so deliveries that failed together no longer wake at the same instant. " +
  "This paragraph is long enough to wrap over several lines in both the desktop column and the 390 pt phone column, which gives a row a height the estimate cannot guess.";

function codeReply(marker: string): string {
  const lines = Array.from({ length: 18 }, (_, i) => `  const step_${i} = backoff(attempt + ${i}) + jitter(${i});`);
  return [
    `${marker} here is the helper and the patch.`,
    "",
    "```ts",
    "export function backoff(attempt: number): number {",
    ...lines,
    "  return Math.round(Math.random() * base);",
    "}",
    "```",
    "",
    "> Jitter trades a little average latency for far fewer thundering herds.",
  ].join("\n");
}

function longReply(marker: string): string {
  const paragraphs = Array.from({ length: 8 }, (_, i) => `${i + 1}. ${PARAGRAPH}`);
  return [`${marker} summary of the retry audit:`, ...paragraphs].join("\n\n");
}

/**
 * A long session: `turns` turns, oldest first. With the "runs" shape, each turn goes on after its reply with `RUN` assistant
 * messages of thinking and one tool call each: they form one group of calls, so a page that ends inside it extends that group
 * when it lands, and the first loaded row (a thought, a call) is replaced by the group's row, which takes an older call's id.
 * The "todos" shape also ends each turn with a task list write: its rows are derived from the list before it, so the first
 * loaded one changes (one "created" row becomes the changes since the older list) when the older page lands.
 */
export function olderPageMessages(now: number, turns: number, shape: OlderPageShape = "plain"): MessageInfo[] {
  idSeq = 0;
  const start = now - 600 * MIN;
  const list: MessageInfo[] = [];
  let seq = 0;
  for (let turn = 0; turn < turns; turn++) {
    const at = start + turn * 90_000;
    const kind = turn % 7;
    const u = olderPageMarker(turn, "U");
    const a = olderPageMarker(turn, "A");
    if (kind === 0) {
      list.push(user(at, `${u} Where are webhook deliveries queued?`));
      list.push(assistant(at + 2000, [text(`${a} In \`src/queue/outbox.ts\`: a table-backed outbox polled every second.`)]));
    } else if (kind === 1) {
      list.push(user(at, `${u} ${PARAGRAPH} ${PARAGRAPH}`));
      list.push(assistant(at + 2000, [text(longReply(a))]));
    } else if (kind === 2) {
      list.push(user(at, `${u} Check the retry paths.`));
      const calls = Array.from({ length: 5 }, (_, i) =>
        tool(
          `call_pg_${turn}_${i}`,
          i % 2 === 0 ? "grep" : "read",
          completed({ pattern: `${olderPageMarker(turn, `T${i}`)} backoff\\(`, path: "src" }, `src/dispatch/${olderPageMarker(turn, `T${i}`)}.ts:1: match`),
          at + 3000 + i * 500,
        ),
      );
      list.push(assistant(at + 2000, [...calls, text(`${a} Found the retry sites in the group above.`)]));
    } else if (kind === 3) {
      list.push(user(at, `${u} Capture the dashboard screenshot.`));
      list.push(
        assistant(at + 2000, [
          tool(
            `call_pg_${turn}_shot`,
            "screenshot",
            completed(
              { url: `http://localhost:3000/${olderPageMarker(turn, "A")}` },
              "Captured screenshot.",
              [
                { type: "text", text: `${a} Captured the dashboard.` },
                { type: "file", mime: "image/png", uri: `data:image/png;base64,${turn % 2 === 0 ? WIDE : TALL}`, name: `${olderPageMarker(turn, "A")}.png` },
              ],
            ),
            at + 3000,
          ),
        ]),
      );
    } else if (kind === 4) {
      list.push(user(at, `${u} Write the helper.`));
      list.push(assistant(at + 2000, [text(codeReply(a))]));
    } else if (kind === 5) {
      const attachment = (name: string, data: string) => ({ data, mime: "image/png", source: { type: "inline" }, name });
      list.push(user(at, `${u} Look at these screenshots.`, [attachment(`${olderPageMarker(turn, "U")}.png`, WIDE)]));
      list.push(assistant(at + 2000, [text(`${a} Read both screenshots; the timer column is the only change.`)]));
    } else {
      list.push(user(at, `${u} Run the whole suite.`));
      const calls = Array.from({ length: 12 }, (_, i) =>
        tool(
          `call_pg_${turn}_${i}`,
          "shell",
          completed({ command: `${olderPageMarker(turn, `T${i}`)} bun test test/${i}.test.ts` }, `${i + 1} pass`),
          at + 3000 + i * 300,
        ),
      );
      list.push(assistant(at + 2000, [text(`${a} Running the checks:`), ...calls]));
    }
    if (shape !== "plain") {
      for (let i = 0; i < RUN; i++) {
        const when = at + 5000 + i * 1000;
        list.push(
          assistant(when, [
            reasoning(`Thinking about step ${i} of the audit.`),
            tool(`call_pg_${turn}_run_${i}`, "shell", completed({ command: `${olderPageMarker(turn, `R${i}`)} bun test test/${i}.test.ts` }, `${i + 1} pass`), when + 100),
          ]),
        );
      }
    }
    if (shape === "todos") {
      const states = ["pending", "in_progress", "completed"];
      const todos = Array.from({ length: 4 }, (_, i) => ({ content: `Audit step ${i}`, status: states[(turn + i) % 3] }));
      list.push(assistant(at + 5000 + RUN * 1000, [tool(`call_pg_${turn}_todo`, "todowrite", completed({ todos }, "Updated the task list."), at + 5100 + RUN * 1000)]));
    }
    list.push(idle(at + 40_000));
    seq++;
  }
  return list;
}
