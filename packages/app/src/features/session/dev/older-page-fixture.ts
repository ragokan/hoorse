// Dev fixture for the older-page scroll anchor sweep (older-page-anchor.test.tsx): a long chat whose rows have
// unique text markers, mixed heights, tool cards and groups, code blocks and screenshots, so a test can name the
// row it is watching across an older-page prepend.
import type { AssistantContent, AssistantMessage, MessageInfo, ToolState } from "../../../core";
import { createMessageID } from "../../../core/ids";
import { gradientPng } from "../../timeline/dev/png";

const MIN = 60_000;
const MODEL = { providerID: "anthropic", id: "claude-sonnet-5-5" };
const WIDE = gradientPng(180, 100, [52, 84, 160], [140, 70, 170]);
const TALL = gradientPng(90, 160, [30, 120, 110], [200, 170, 60]);

/** The unique marker of turn `turn`'s row `kind` (U: prompt, A: reply, T<call>: tool call). */
export function olderPageMarker(turn: number, kind: string): string {
  return `PG-${String(turn).padStart(4, "0")}-${kind}`;
}

function text(value: string): AssistantContent {
  return { type: "text", text: value };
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
    id: createMessageID(at),
    type: "user",
    text: body,
    time: { created: at },
    ...(files ? { files } : {}),
  } as unknown as MessageInfo;
}

function assistant(at: number, content: AssistantContent[]): AssistantMessage {
  return {
    id: createMessageID(at),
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
  return { id: createMessageID(at), type: "idle", outcome: "succeeded", time: { created: at } } as MessageInfo;
}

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

/** A long session: `turns` turns (three messages each), oldest first. */
export function olderPageMessages(now: number, turns: number): MessageInfo[] {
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
    list.push(idle(at + 40_000));
    seq++;
  }
  return list;
}
