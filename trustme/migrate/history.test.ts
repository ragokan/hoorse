import { Database } from "bun:sqlite";
import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { startOpenCode } from "../../test-utils/opencode";
import { startFakeModel } from "../../test-utils/opencode-model";
import {
  buildPastChats,
  dateRange,
  exportHistory,
  formatChats,
  importPastChats,
  legacyId,
  MAX_TOOL_TEXT,
  type PastChat,
  readLegacyRows,
} from "./history";

let dir = "";
let older = "";
let newer = "";
const DAY = Date.UTC(2026, 11, 6, 9, 0);
const MIN = 60_000;

function createDb(path: string): Database {
  const db = new Database(path, { create: true });
  db.exec(`
    create table agents (id text primary key, slug text);
    create table users (id text primary key, email text, common_name text, name text, role text, avatar text);
    create table threads (id text primary key, agent_id text, title text, kind text, engine text);
    create table events (thread_id text, seq integer, kind text, payload text, ts integer, primary key (thread_id, seq));
    create table agent_history (id text primary key, agent_id text, thread_id text, run_id text, at integer, line text);
    create table runs (id text primary key, agent_id text, trigger text, status text, queued_at integer,
      started_at integer, summary text, acting_user_id text);
    insert into agents values ('a-home', 'home'), ('a-garden', 'garden'), ('a-gone', 'gone');
    insert into users values ('u-alex', null, null, 'Alex', 'admin', null), ('u-sam', null, null, 'Sam', 'member', null);
    insert into threads values ('t-home', 'a-home', null, 'main', 'claude'), ('t-trip', 'a-home', 'Trip plans', 'thread', 'claude'),
      ('t-garden', 'a-garden', null, 'main', 'aisdk'), ('t-gone', 'a-gone', null, 'main', 'claude');
  `);
  return db;
}

function event(
  db: Database,
  thread: string,
  seq: number,
  kind: string,
  payload: object,
  ts: number,
) {
  db.query("insert or replace into events values (?, ?, ?, ?, ?)").run(
    thread,
    seq,
    kind,
    JSON.stringify(payload),
    ts,
  );
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "trustme-history-"));
  older = join(dir, "older.sqlite");
  newer = join(dir, "newer.sqlite");
  // The older copy holds the first conversation, cleared at seq 20.
  const a = createDb(older);
  event(
    a,
    "t-home",
    1,
    "user_message",
    {
      messageId: "m1",
      text: "Plan dinner for Friday",
      author: { type: "user", userId: "u-alex", name: "Alex" },
      attachments: [{ name: "menu.pdf" }],
    },
    DAY,
  );
  event(
    a,
    "t-home",
    2,
    "run_started",
    { runId: "r1", trigger: "user", model: "claude-opus-4-5" },
    DAY + 1,
  );
  event(
    a,
    "t-home",
    3,
    "assistant_started",
    { messageId: "x1", model: "claude-opus-4-5" },
    DAY + 2,
  );
  event(
    a,
    "t-home",
    4,
    "reasoning_completed",
    { messageId: "x1", index: 0, text: "Thinking about the menu" },
    DAY + 3,
  );
  event(
    a,
    "t-home",
    5,
    "tool_call",
    {
      messageId: "x1",
      index: 1,
      toolUseId: "tu1",
      name: "WebSearch",
      input: { query: "vegetarian dinner" },
    },
    DAY + 4,
  );
  event(
    a,
    "t-home",
    6,
    "tool_result",
    { toolUseId: "tu1", result: "r".repeat(MAX_TOOL_TEXT + 50), isError: false },
    DAY + 5,
  );
  event(
    a,
    "t-home",
    7,
    "tool_call",
    {
      messageId: "x1",
      index: 2,
      toolUseId: "tu2",
      name: "WebFetch",
      input: { url: "https://example.test" },
    },
    DAY + 6,
  );
  event(a, "t-home", 8, "text_delta", { messageId: "x1", index: 3, delta: "Here is " }, DAY + 7);
  event(a, "t-home", 9, "text_delta", { messageId: "x1", index: 3, delta: "a plan." }, DAY + 8);
  event(
    a,
    "t-home",
    10,
    "assistant_completed",
    { messageId: "x1", stopReason: "end_turn" },
    DAY + 9,
  );
  event(a, "t-home", 11, "file_shared", { file: { name: "plan.md" } }, DAY + 10);
  event(a, "t-home", 12, "context", { used: 1, window: 2 }, DAY + 11);
  event(a, "t-home", 20, "thread_cleared", { by: "u-alex", name: "Alex" }, DAY + 2 * MIN);
  a.query(
    "insert into runs values ('r1', 'a-home', 'user', 'finished', ?, ?, 'Planned dinner', 'u-alex')",
  ).run(DAY, DAY + 1);
  a.query(
    "insert into runs values ('r0', 'a-home', 'schedule', 'finished', ?, null, 'Morning check', null)",
  ).run(DAY - 3 * 86_400_000);
  a.query(
    "insert into agent_history values ('h1', 'a-home', 't-home', 'r1', ?, 'Dinner plan for Friday')",
  ).run(DAY);
  a.query(
    "insert into agent_history values ('h2', 'a-home', null, null, ?, 'Imported note line')",
  ).run(DAY - 9 * 86_400_000);
  a.close();
  // The newer copy lost those events to the clear but holds the next conversation and the named thread.
  const b = createDb(newer);
  event(b, "t-home", 20, "thread_cleared", { by: "u-alex", name: "Alex" }, DAY + 2 * MIN);
  event(
    b,
    "t-home",
    21,
    "user_message",
    { messageId: "m2", text: "Water the plants", author: { type: "schedule", name: "Daily" } },
    DAY + 86_400_000,
  );
  event(
    b,
    "t-home",
    22,
    "assistant_started",
    { messageId: "x2", model: "claude-opus-4-5" },
    DAY + 86_400_000 + 1,
  );
  event(
    b,
    "t-home",
    23,
    "text_completed",
    { messageId: "x2", index: 0, text: "Done." },
    DAY + 86_400_000 + 2,
  );
  event(
    b,
    "t-home",
    24,
    "user_message",
    { messageId: "m3", text: "Thanks", author: { type: "user", userId: "u-sam", name: "Sam" } },
    DAY + 86_400_000 + 3 * MIN,
  );
  event(
    b,
    "t-trip",
    1,
    "user_message",
    {
      messageId: "m4",
      text: "Trains to the coast?",
      author: { type: "user", userId: "u-sam", name: "Sam" },
    },
    DAY + 2 * 86_400_000,
  );
  event(
    b,
    "t-trip",
    2,
    "assistant_started",
    { messageId: "x4", model: "claude-opus-4-5" },
    DAY + 2 * 86_400_000 + 1,
  );
  event(
    b,
    "t-trip",
    3,
    "text_completed",
    { messageId: "x4", index: 0, text: "Two a day." },
    DAY + 2 * 86_400_000 + 2,
  );
  event(b, "t-garden", 5, "thread_cleared", { by: "u-sam", name: "Sam" }, DAY);
  event(
    b,
    "t-gone",
    1,
    "user_message",
    {
      messageId: "m9",
      text: "Not migrated",
      author: { type: "user", userId: "u-sam", name: "Sam" },
    },
    DAY,
  );
  b.close();
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

const targets = (home: string) =>
  new Map([
    ["home", { directory: home, agent: "home" }],
    ["garden", { directory: home, agent: "garden" }],
  ]);

const content = (chat: PastChat | undefined, index: number) =>
  (chat?.messages[index]?.content ?? []) as Array<Record<string, unknown>>;

test("ids keep OpenCode's shape and order, and the same row always gets the same id", () => {
  const a = legacyId("ses", DAY, "chat:t:0", "descending");
  const b = legacyId("ses", DAY + MIN, "chat:t:1", "descending");
  expect(a).toMatch(/^ses_[0-9a-f]{12}[0-9A-Za-z]{14}$/);
  expect(legacyId("ses", DAY, "chat:t:0", "descending")).toBe(a);
  expect(b < a).toBe(true);
  expect(legacyId("msg", DAY, "x", "ascending") < legacyId("msg", DAY + 1, "y", "ascending")).toBe(
    true,
  );
  expect(dateRange(DAY, DAY + 1, "UTC")).toBe("6 Dec");
  expect(dateRange(DAY, DAY + 86_400_000, "UTC")).toBe("6–7 Dec");
  expect(dateRange(Date.UTC(2026, 10, 30), DAY, "UTC")).toBe("30 Nov – 6 Dec");
});

test("copies merge, and each conversation between clears becomes one past chat", () => {
  const rows = readLegacyRows([older, newer]);
  const chats = buildPastChats(rows, { targets: targets("/agents/home"), timeZone: "UTC" });
  const conversations = chats.filter((chat) => chat.kind === "chat");
  expect(conversations.map((chat) => chat.title)).toEqual([
    "Earlier chat · 6 Dec",
    "Earlier chat · 7 Dec",
    "Trip plans · 8 Dec",
  ]);
  // The agent without a folder is left out; a thread with only a clear makes no chat.
  expect(chats.some((chat) => chat.slug === "gone")).toBe(false);
  expect(chats.some((chat) => chat.slug === "garden")).toBe(false);

  const [first, second] = conversations;
  // Each turn ends with an idle message, as OpenCode ends one; the ids keep the messages' order.
  expect(first?.messages.map((message) => message.type)).toEqual(["user", "assistant", "idle"]);
  expect(first?.messages[2]).toMatchObject({ outcome: "succeeded" });
  for (const chat of conversations) {
    const ids = chat.messages.map((message) => message.id);
    expect([...ids].sort()).toEqual(ids);
    expect(chat.messages.at(-1)?.type).toBe("idle");
  }
  expect(first?.messages[0]).toMatchObject({
    text: "Plan dinner for Friday\n\n[Attached: menu.pdf]",
    metadata: { trustme: { author: "alex" } },
  });
  const parts = content(first, 1);
  expect(parts.map((part) => part.type)).toEqual(["reasoning", "tool", "tool", "text", "text"]);
  expect(parts[1]).toMatchObject({
    name: "WebSearch",
    state: { status: "completed", input: { query: "vegetarian dinner" } },
  });
  const state = parts[1]?.state as { content?: Array<{ text: string }> } | undefined;
  const shortened = state?.content?.[0]?.text ?? "";
  expect(shortened.endsWith("… (shortened)")).toBe(true);
  expect(shortened.length).toBeLessThan(MAX_TOOL_TEXT + 20);
  expect(parts[2]).toMatchObject({
    name: "WebFetch",
    state: { status: "error", error: { type: "interrupted" } },
  });
  expect(parts[3]).toEqual({ type: "text", text: "Here is a plan." });
  expect(parts[4]).toEqual({ type: "text", text: "Shared file: plan.md" });
  expect(first?.messages[1]).toMatchObject({
    agent: "home",
    model: { providerID: "claude-agent", id: "claude-opus-4-5" },
    finish: "stop",
  });

  // A scheduled prompt keeps who sent it without being a person's message.
  expect(second?.messages[0]).toMatchObject({
    metadata: { trustme: { legacyAuthor: { type: "schedule", name: "Daily" } } },
  });
  expect(second?.messages.map((message) => message.type)).toEqual([
    "user",
    "assistant",
    "idle",
    "user",
    "idle",
  ]);
  expect(second?.messages[3]).toMatchObject({ metadata: { trustme: { author: "sam" } } });
  expect(second?.counts).toEqual({ people: 2, replies: 1, tools: 0 });

  // A rebuild gives the same ids.
  const again = buildPastChats(readLegacyRows([older, newer]), {
    targets: targets("/agents/home"),
    timeZone: "UTC",
  });
  expect(again.map((chat) => chat.id)).toEqual(chats.map((chat) => chat.id));
  expect(again.flatMap((chat) => chat.messages.map((message) => message.id))).toEqual(
    chats.flatMap((chat) => chat.messages.map((message) => message.id)),
  );
});

test("the earlier history chat lists runs and lines day by day, and exports as private Markdown", () => {
  const chats = buildPastChats(readLegacyRows([older, newer]), {
    targets: targets("/agents/home"),
    timeZone: "UTC",
  });
  const history = chats.find((chat) => chat.kind === "history" && chat.slug === "home");
  expect(history?.title).toBe("Earlier history · 27 Nov – 6 Dec");
  const days = history?.messages.map(
    (message) => (content(history, history.messages.indexOf(message))[0]?.text as string) ?? "",
  );
  expect(days).toEqual([
    "**Friday 27 November**\n\n- 09:00 · Imported note line",
    "**Thursday 3 December**\n\n- 09:00 · Scheduled · Morning check",
    "**Sunday 6 December**\n\n- 09:00 · Alex · Dinner plan for Friday",
  ]);
  expect(formatChats(chats).split("\n")[1]).toBe("home | 3 | 4 | 3 | 2 | 3");
  const out = join(dir, "export");
  const [file] = exportHistory(chats, out);
  expect(file).toBe(join(out, "home.md"));
  expect(readFileSync(file ?? "", "utf8")).toContain("- 09:00 · Alex · Dinner plan for Friday");
  expect(statSync(out).mode & 0o777).toBe(0o700);
  expect(statSync(file ?? "").mode & 0o777).toBe(0o600);
});

test("in the isolated OpenCode, past chats import archived and readable, once, without a model call", async () => {
  const model = startFakeModel({ turns: [] });
  // The Trustme plugin with automatic memories on: imported chats must not start memory checks.
  const root = mkdtempSync(join(tmpdir(), "trustme-history-root-"));
  const plugin = pathToFileURL(join(import.meta.dir, "..", "opencode-plugin")).href;
  const service = await startOpenCode({
    config: model.config,
    plugins: [{ package: plugin, options: { root, memoryQuietMs: 20 } }],
  });
  try {
    const home = realpathSync(service.directory);
    writeFileSync(
      join(service.root, "config/opencode/trustme-agents.json"),
      JSON.stringify({ agents: { [home]: {} } }),
      { mode: 0o600 },
    );
    const chats = buildPastChats(readLegacyRows([older, newer]), {
      targets: targets(home),
      timeZone: "UTC",
    });
    const first = await importPastChats(service.client, chats);
    expect(first.imported).toHaveLength(chats.length);
    expect(first.existing).toHaveLength(0);

    for (const chat of chats) {
      const info = await service.client.session.get({ sessionID: chat.id });
      expect(info.title).toBe(chat.title);
      expect(info.time.archived).toBe(chat.updated);
      expect(info.time.created).toBe(chat.created);
      expect(info.location.directory).toBe(home);
      expect(info.metadata).toMatchObject({ trustme: { legacy: chat.key } });
      const messages = (await service.client.session.context({
        sessionID: chat.id,
      })) as unknown as Array<{
        id: string;
        type: string;
        metadata?: unknown;
        content?: Array<{ type: string; state?: { status: string } }>;
      }>;
      const shown = messages.filter((message) =>
        ["user", "assistant", "idle"].includes(message.type),
      );
      expect(shown.map((message) => message.id)).toEqual(
        chat.messages.map((message) => message.id),
      );
    }
    const dinner = chats.find((chat) => chat.title === "Earlier chat · 6 Dec");
    const read = (await service.client.session.context({
      sessionID: dinner?.id ?? "",
    })) as unknown as Array<{
      type: string;
      metadata?: unknown;
      content?: Array<{ type: string; state?: { status: string } }>;
    }>;
    expect(read.find((message) => message.type === "user")?.metadata).toEqual({
      trustme: { author: "alex" },
    });
    expect(
      read
        .find((message) => message.type === "assistant")
        ?.content?.map((part) => part.state?.status ?? part.type),
    ).toEqual(["reasoning", "completed", "error", "text", "text"]);

    const second = await importPastChats(service.client, chats);
    expect(second.imported).toHaveLength(0);
    expect(second.existing).toHaveLength(chats.length);
    await Bun.sleep(500);
    const plugins = await service.client.plugin.list({ location: { directory: home } });
    expect(plugins.data.map((entry) => entry.id)).toContain("trustme");
    expect(model.requests).toHaveLength(0);
    expect(existsSync(join(root, "memory"))).toBe(false);
  } finally {
    await service.stop();
    await model.stop();
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);
