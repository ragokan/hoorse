// Synthetic fixture data: folders, sessions in every status, and one long timeline with every
// part kind. Everything here is made up for UI work; no real conversation content.
import type {
  Agent,
  AssistantContent,
  AssistantMessage,
  CatalogModel,
  InboxItem,
  FormInfo,
  MessageInfo,
  PermissionRequest,
  Project,
  Provider,
  SessionInfo,
  ToolState,
} from "../types";
import { fixtureAgent, fixtureCompleted, fixtureModel, fixtureProvider, fixtureTokens } from "./builders";

export const FIXTURE_HOME = "/Users/demo";
export const FIXTURE_CONTROL = `${FIXTURE_HOME}/.hoorse/control`;
export const FOLDERS = {
  aurora: `${FIXTURE_HOME}/code/aurora`,
  auroraWorktree: `${FIXTURE_HOME}/code/aurora-worktrees/feature-retry`,
  harbor: `${FIXTURE_HOME}/code/harbor-api`,
  notes: `${FIXTURE_HOME}/notes`,
  lab: `${FIXTURE_HOME}/code/signal-lab`,
} as const;

/** Session ids by what they show. */
export const fixtureIds = {
  working: "ses_fx_working",
  waitingRetry: "ses_fx_retry",
  needsPermission: "ses_fx_permission",
  needsAnswer: "ses_fx_question",
  readyToReview: "ses_fx_review",
  failed: "ses_fx_failed",
  idle: "ses_fx_idle",
  done: "ses_fx_done",
  agedDone: "ses_fx_aged",
  parent: "ses_fx_parent",
  childRunning: "ses_fx_child_running",
  childDone: "ses_fx_child_done",
  worktree: "ses_fx_worktree",
  notes: "ses_fx_notes",
  archived: "ses_fx_archived",
  archivedDone: "ses_fx_archived_done",
  archivedFailed: "ses_fx_archived_failed",
  /** An archived subagent whose parent is still active. */
  archivedChild: "ses_fx_archived_child",
  longTimeline: "ses_fx_timeline",
  untitled: "ses_fx_untitled",
  /** Sessions on the second (offline) fixture host. */
  remoteA: "ses_fx_remote_a",
  remoteB: "ses_fx_remote_b",
} as const;

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const MODEL = { providerID: "anthropic", id: "claude-sonnet-5-5" };

let seq = 0;
function msgID(at: number) {
  // Same shape as createMessageID (time-ordered), deterministic per fixture build.
  const value = BigInt(Math.floor(at)) * 0x1000n + BigInt(++seq % 4096);
  return `msg_${value.toString(16).padStart(12, "0").slice(-12)}fx${String(seq).padStart(12, "0")}`;
}

function session(
  id: string,
  directory: string,
  projectID: string,
  title: string | undefined,
  time: SessionInfo["time"],
  extra: Partial<SessionInfo> = {},
): SessionInfo {
  return {
    id,
    projectID,
    agent: "build",
    model: MODEL,
    cost: 0.42,
    tokens: { input: 18_200, output: 2_300, reasoning: 640, cache: { read: 54_000, write: 3_100 } },
    time,
    ...(title !== undefined ? { title } : {}),
    location: { directory },
    ...extra,
  };
}

export interface FixtureSnapshot {
  now: number;
  projects: Project[];
  sessions: SessionInfo[];
  archived: SessionInfo[];
  active: string[];
  messages: Record<string, MessageInfo[]>;
  /** Queued prompts not delivered yet, by session. */
  inbox: Record<string, InboxItem[]>;
  permissions: PermissionRequest[];
  forms: FormInfo[];
  edges: { parentSessionID: string; sessionID: string; operationID?: string }[];
  done: { sessionID: string; stay: number }[];
  /** The daemon's pins (session-pins.json): empty until a test or a dev scenario sets them. */
  pins?: { sessionID: string; pinnedAt: number }[];
  agents: Agent[];
  models: CatalogModel[];
  providers: Provider[];
  files: Record<string, string>;
  /** Binary files by absolute path (images and other bytes), next to the text `files`. */
  binaryFiles?: Record<string, Uint8Array>;
}

export function buildFixture(now = Date.now()): FixtureSnapshot {
  seq = 0;
  const t = (ago: number) => now - ago;
  const projects: Project[] = [
    {
      id: "prj_aurora",
      canonical: FOLDERS.aurora,
      vcs: "git",
      name: "Aurora",
      icon: { color: "#7c5cff" },
      time: { created: t(40 * DAY), updated: t(2 * MIN), active: t(2 * MIN) },
      sandboxes: [FOLDERS.auroraWorktree],
    },
    {
      id: "prj_harbor",
      canonical: FOLDERS.harbor,
      vcs: "git",
      name: "",
      time: { created: t(90 * DAY), updated: t(20 * MIN), active: t(20 * MIN) },
      sandboxes: [],
    },
    {
      id: "prj_lab",
      canonical: FOLDERS.lab,
      vcs: "git",
      name: "Signal Lab",
      time: { created: t(10 * DAY), updated: t(3 * DAY), active: t(3 * DAY) },
      sandboxes: [],
    },
    {
      id: "global",
      canonical: "/",
      time: { created: t(120 * DAY), updated: t(4 * HOUR), active: t(4 * HOUR) },
      sandboxes: [],
    },
    {
      id: "prj_control",
      canonical: FIXTURE_CONTROL,
      time: { created: t(120 * DAY), updated: t(1 * DAY), active: t(1 * DAY) },
      sandboxes: [],
    },
  ];

  const ids = fixtureIds;
  const sessions: SessionInfo[] = [
    session(ids.working, FOLDERS.aurora, "prj_aurora", "Add jittered retries to the webhook dispatcher", {
      created: t(50 * MIN),
      updated: t(10_000),
      busy: t(3 * MIN),
      idle: t(30 * MIN),
      viewed: t(30 * MIN),
    }),
    session(ids.waitingRetry, FOLDERS.aurora, "prj_aurora", "Regenerate API client from the OpenAPI spec", {
      created: t(3 * HOUR),
      updated: t(40_000),
      busy: t(6 * MIN),
      idle: t(2 * HOUR),
      viewed: t(2 * HOUR),
    }),
    session(ids.needsPermission, FOLDERS.harbor, "prj_harbor", "Migrate billing tables to the new schema", {
      created: t(2 * HOUR),
      updated: t(2 * MIN),
      busy: t(9 * MIN),
      idle: t(1 * HOUR),
      viewed: t(1 * HOUR),
    }),
    session(ids.needsAnswer, FOLDERS.harbor, "prj_harbor", "Pick a caching strategy for search results", {
      created: t(5 * HOUR),
      updated: t(4 * MIN),
      busy: t(12 * MIN),
      idle: t(4 * HOUR),
      viewed: t(4 * HOUR),
    }),
    session(
      ids.readyToReview,
      FOLDERS.aurora,
      "prj_aurora",
      "Fix flaky timezone test in scheduler",
      { created: t(6 * HOUR), updated: t(25 * MIN), busy: t(40 * MIN), idle: t(25 * MIN), viewed: t(2 * HOUR) },
      { outcome: "succeeded" },
    ),
    session(
      ids.failed,
      FOLDERS.harbor,
      "prj_harbor",
      "Upgrade the ORM to v7",
      { created: t(8 * HOUR), updated: t(50 * MIN), busy: t(70 * MIN), idle: t(50 * MIN), viewed: t(3 * HOUR) },
      { outcome: "failed" },
    ),
    session(
      ids.idle,
      FOLDERS.aurora,
      "prj_aurora",
      "Explain the event bus",
      { created: t(26 * HOUR), updated: t(3 * HOUR), busy: t(3.5 * HOUR), idle: t(3 * HOUR), viewed: t(2.5 * HOUR) },
      { outcome: "succeeded" },
    ),
    session(
      ids.done,
      FOLDERS.lab,
      "prj_lab",
      "Prototype the spectrum view",
      { created: t(30 * HOUR), updated: t(5 * HOUR), busy: t(6 * HOUR), idle: t(5 * HOUR), viewed: t(4 * HOUR) },
      { outcome: "succeeded" },
    ),
    session(
      ids.agedDone,
      FOLDERS.lab,
      "prj_lab",
      "Benchmark FFT backends",
      { created: t(9 * DAY), updated: t(3 * DAY), busy: t(3 * DAY + HOUR), idle: t(3 * DAY), viewed: t(3 * DAY) },
      { outcome: "succeeded" },
    ),
    session(
      ids.parent,
      FOLDERS.aurora,
      "prj_aurora",
      "Audit dependencies for license issues",
      { created: t(70 * MIN), updated: t(60_000), busy: t(65 * MIN), idle: t(20 * MIN), viewed: t(19 * MIN) },
      { outcome: "succeeded" },
    ),
    session(
      ids.childRunning,
      FOLDERS.auroraWorktree,
      "prj_aurora",
      "Subagent: scan npm licenses",
      { created: t(15 * MIN), updated: t(30_000), busy: t(15 * MIN) },
      { parentID: ids.parent, agent: "explore" },
    ),
    session(
      ids.childDone,
      FOLDERS.aurora,
      "prj_aurora",
      "Subagent: scan cargo licenses",
      { created: t(60 * MIN), updated: t(45 * MIN), busy: t(60 * MIN), idle: t(45 * MIN) },
      { parentID: ids.parent, agent: "explore", outcome: "succeeded" },
    ),
    session(
      ids.worktree,
      FOLDERS.auroraWorktree,
      "prj_aurora_wt",
      "Retry feature branch cleanup",
      { created: t(2 * DAY), updated: t(20 * HOUR), busy: t(21 * HOUR), idle: t(20 * HOUR), viewed: t(19 * HOUR) },
      { outcome: "succeeded" },
    ),
    session(
      ids.notes,
      FOLDERS.notes,
      "global",
      "Draft the weekly update",
      { created: t(4 * HOUR), updated: t(4 * HOUR - 5 * MIN), busy: t(4 * HOUR), idle: t(4 * HOUR - 5 * MIN), viewed: t(3 * HOUR) },
      { outcome: "succeeded" },
    ),
    session(
      ids.longTimeline,
      FOLDERS.harbor,
      "prj_harbor",
      "Harden the webhook dispatcher",
      { created: t(7 * HOUR), updated: t(30_000), busy: t(4 * MIN), idle: t(25 * MIN), viewed: t(25 * MIN) },
      { outcome: "succeeded", cost: 3.18 },
    ),
    session(ids.untitled, FOLDERS.lab, "prj_lab", undefined, {
      created: t(2 * MIN),
      updated: t(2 * MIN),
    }),
  ];
  const archived = [
    session(
      ids.archived,
      FOLDERS.aurora,
      "prj_aurora",
      "Old spike: GraphQL gateway",
      { created: t(20 * DAY), updated: t(15 * DAY), idle: t(15 * DAY), viewed: t(15 * DAY), archived: t(14 * DAY) },
      { outcome: "succeeded" },
    ),
    session(
      ids.archivedDone,
      FOLDERS.harbor,
      "prj_harbor",
      "Retry policy notes",
      { created: t(12 * DAY), updated: t(9 * DAY), idle: t(9 * DAY), viewed: t(9 * DAY), archived: t(8 * DAY) },
      { outcome: "succeeded" },
    ),
    session(
      ids.archivedFailed,
      FOLDERS.harbor,
      "prj_harbor",
      "Webhook signing spike",
      { created: t(5 * DAY), updated: t(3 * DAY), idle: t(3 * DAY), viewed: t(4 * DAY), archived: t(2 * DAY) },
      { outcome: "failed" },
    ),
    session(
      ids.archivedChild,
      FOLDERS.aurora,
      "prj_aurora",
      "Subagent: probe the old gateway",
      { created: t(4 * DAY), updated: t(3 * DAY), idle: t(3 * DAY), viewed: t(3 * DAY), archived: t(2 * DAY) },
      { parentID: ids.parent, agent: "explore", outcome: "succeeded" },
    ),
  ];
  const active = [ids.working, ids.waitingRetry, ids.needsPermission, ids.needsAnswer, ids.childRunning, ids.longTimeline];

  const messages: Record<string, MessageInfo[]> = {};
  messages[ids.longTimeline] = longTimeline(now);
  messages[ids.working] = shortTurn(now, "Add jittered retries to the dispatcher.", true);
  messages[ids.readyToReview] = shortTurn(now - 25 * MIN, "Why does the scheduler test fail around midnight UTC?", false);
  messages[ids.idle] = shortTurn(now - 3 * HOUR, "How do events flow from the API to the workers?", false);
  messages[ids.waitingRetry] = retryTurn(now);
  messages[ids.failed] = failedTurn(now - 50 * MIN);

  const inbox: Record<string, InboxItem[]> = {
    [ids.working]: [
      {
        id: msgID(now - 30_000),
        sessionID: ids.working,
        time: { created: now - 30_000 },
        delivery: "queue",
        type: "user",
        payload: { text: "Also add a test for the 30 s cap." },
      },
    ],
  };

  const longMessages = messages[ids.longTimeline]!;
  const runningAssistant = [...longMessages].reverse().find((m): m is AssistantMessage => m.type === "assistant")!;
  const pendingTool = runningAssistant.content.find(
    (part): part is Extract<AssistantContent, { type: "tool" }> => part.type === "tool" && part.state.status === "running",
  );

  const permissions: PermissionRequest[] = [
    {
      id: "per_fx_migration",
      sessionID: ids.needsPermission,
      action: "shell",
      resources: ["psql -f migrations/0042_billing_v2.sql"],
      save: ["psql *"],
      metadata: { command: "psql -f migrations/0042_billing_v2.sql", description: "Apply the billing migration" },
      message: "Run the database migration against the local database?",
    },
    {
      id: "per_fx_edit",
      sessionID: ids.longTimeline,
      action: "edit",
      resources: ["src/dispatch/backoff.ts"],
      metadata: {
        files: [
          {
            file: "src/dispatch/backoff.ts",
            patch:
              "--- a/src/dispatch/backoff.ts\n+++ b/src/dispatch/backoff.ts\n@@ -1,6 +1,9 @@\n export function backoff(attempt: number): number {\n-  return Math.min(30_000, 2 ** attempt * 100);\n+  const base = Math.min(30_000, 2 ** attempt * 100);\n+  // Full jitter keeps retries from synchronizing.\n+  return Math.round(Math.random() * base);\n }\n",
          },
        ],
      },
      ...(pendingTool ? { source: { type: "tool" as const, messageID: runningAssistant.id, id: pendingTool.id } } : {}),
    },
  ];

  const forms: FormInfo[] = [
    {
      id: "frm_fx_cache",
      sessionID: ids.needsAnswer,
      title: "Caching strategy",
      metadata: { kind: "question" },
      fields: [
        {
          key: "q0",
          type: "string",
          title: "Which cache should search results use?",
          description: "Results are ~40 KB each and change every few minutes.",
          options: [
            { value: "redis", label: "Redis", description: "Shared across instances, needs ops work" },
            { value: "memory", label: "In-process LRU", description: "Fast, per instance" },
            { value: "none", label: "No cache", description: "Optimize the query instead" },
          ],
          custom: true,
        },
        {
          key: "q1",
          type: "multiselect",
          title: "Which invalidation signals apply?",
          options: [
            { value: "ttl", label: "TTL" },
            { value: "write", label: "On write" },
            { value: "manual", label: "Manual purge" },
          ],
          custom: true,
        },
        { key: "q2", type: "boolean", title: "Warm the cache on deploy?", default: false },
      ],
    },
  ];

  const edges = [
    { parentSessionID: ids.parent, sessionID: ids.childRunning, operationID: "op_fx_1" },
    { parentSessionID: ids.parent, sessionID: ids.childDone, operationID: "op_fx_2" },
  ];

  const done = [{ sessionID: ids.done, stay: Math.max(t(30 * HOUR), t(6 * HOUR), t(5 * HOUR)) }];

  const agents: Agent[] = [
    fixtureAgent({ id: "build", name: "build", description: "Writes and runs code", color: "#4f8cff" }),
    fixtureAgent({ id: "plan", name: "plan", description: "Plans without editing files", color: "#e6a23c" }),
    fixtureAgent({ id: "explore", name: "explore", description: "Read-only research helper", mode: "subagent" }),
    fixtureAgent({ id: "title", name: "title", hidden: true }),
  ];
  const providers: Provider[] = [
    fixtureProvider({ id: "anthropic", name: "Anthropic" }),
    fixtureProvider({ id: "openai", name: "OpenAI" }),
  ];
  const models: CatalogModel[] = [
    fixtureModel({
      id: "claude-sonnet-5-5",
      providerID: "anthropic",
      name: "Claude Sonnet 5.5",
      family: "claude-sonnet",
      variants: [{ id: "low" }, { id: "high" }],
      limit: { context: 1_000_000, output: 64_000 },
    }),
    fixtureModel({
      id: "claude-opus-5-5",
      providerID: "anthropic",
      name: "Claude Opus 5.5",
      family: "claude-opus",
      variants: [{ id: "low" }, { id: "high" }, { id: "max" }],
      limit: { context: 1_000_000, output: 64_000 },
    }),
    fixtureModel({
      id: "claude-haiku-5-5",
      providerID: "anthropic",
      name: "Claude Haiku 5.5",
      family: "claude-haiku",
      limit: { context: 400_000, output: 32_000 },
    }),
    fixtureModel({ id: "gpt-legacy", providerID: "openai", name: "GPT Legacy", status: "deprecated" }),
    fixtureModel({ id: "gpt-next", providerID: "openai", name: "GPT Next", variants: [{ id: "high" }] }),
  ];

  const files: Record<string, string> = {
    [`${FOLDERS.harbor}/README.md`]: "# harbor-api\n\nA small webhook delivery service used in fixtures.\n",
    [`${FOLDERS.harbor}/package.json`]: '{\n  "name": "harbor-api",\n  "version": "0.3.0"\n}\n',
    [`${FOLDERS.harbor}/src/dispatch/backoff.ts`]:
      "export function backoff(attempt: number): number {\n  return Math.min(30_000, 2 ** attempt * 100);\n}\n",
    [`${FOLDERS.harbor}/src/dispatch/dispatcher.ts`]:
      'import { backoff } from "./backoff";\n\nexport async function deliver(url: string, body: string, attempt = 0) {\n  const response = await fetch(url, { method: "POST", body });\n  if (response.ok || attempt >= 5) return response;\n  await new Promise((resolve) => setTimeout(resolve, backoff(attempt)));\n  return deliver(url, body, attempt + 1);\n}\n',
    [`${FOLDERS.harbor}/test/backoff.test.ts`]:
      'import { backoff } from "../src/dispatch/backoff";\n\ntest("caps at 30s", () => {\n  expect(backoff(20)).toBeLessThanOrEqual(30_000);\n});\n',
    [`${FOLDERS.aurora}/README.md`]: "# Aurora\n\nFixture project.\n",
    [`${FOLDERS.aurora}/src/scheduler.ts`]: "export const tick = () => Date.now();\n",
  };
  const binaryFiles: Record<string, Uint8Array> = {
    [`${FOLDERS.harbor}/test/fixtures/logo.png`]: LOGO_PNG.slice(),
    [`${FOLDERS.harbor}/test/fixtures/payload.bin`]: payloadBin(),
  };

  return {
    now,
    projects,
    sessions,
    archived,
    active,
    messages,
    inbox,
    permissions,
    forms,
    edges,
    done,
    agents,
    models,
    providers,
    files,
    binaryFiles,
  };
}

// ---- binary files ----

/** A 16×16 RGBA PNG (a blue tile with a white wave), so image previews have real pixels. */
// prettier-ignore
const LOGO_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x10, 0x00, 0x00, 0x00, 0x10, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0xf3, 0xff,
  0x61, 0x00, 0x00, 0x00, 0x62, 0x49, 0x44, 0x41, 0x54, 0x78, 0xda, 0x63, 0xd0, 0xcf, 0x7f, 0xcd,
  0x00, 0xc4, 0x0b, 0x80, 0xf8, 0x3f, 0x89, 0x18, 0xa4, 0x87, 0x01, 0xa6, 0x99, 0x5c, 0x03, 0x16,
  0x30, 0x90, 0xa1, 0x11, 0x05, 0x8f, 0x24, 0x03, 0xd0, 0x01, 0xd1, 0x06, 0xe0, 0x03, 0x60, 0x03,
  0x90, 0x4d, 0xc3, 0x67, 0x80, 0xac, 0xdf, 0x0e, 0x14, 0x0c, 0x03, 0x0c, 0xe8, 0x4e, 0x22, 0xa4,
  0x11, 0xdd, 0x10, 0x06, 0x64, 0xd3, 0xb0, 0x01, 0x7c, 0x06, 0x80, 0x30, 0x03, 0xba, 0x93, 0x88,
  0xd5, 0x88, 0x61, 0x00, 0xb9, 0x98, 0x2a, 0x06, 0x2c, 0x80, 0x62, 0x52, 0x35, 0x83, 0xf5, 0x81,
  0x0c, 0x60, 0xa0, 0xc0, 0x00, 0x06, 0x00, 0x46, 0x18, 0x87, 0xef, 0xb9, 0x5b, 0x61, 0x52, 0x00,
  0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

/** A small binary payload (NUL bytes, invalid UTF-8): the daemon reads it as `binary`. */
function payloadBin(): Uint8Array {
  const bytes = new Uint8Array(64);
  bytes.set([0x48, 0x42, 0x52, 0x00, 0x01, 0x00, 0xff, 0xfe]);
  for (let i = 8; i < bytes.length; i++) bytes[i] = (i * 37 + 11) & 0xff;
  return bytes;
}

// ---- timelines ----

function text(value: string): AssistantContent {
  return { type: "text", text: value };
}
function reasoning(value: string, at: number, done = true): AssistantContent {
  return { type: "reasoning", text: value, time: { created: at, ...(done ? { completed: at + 4000 } : {}) } };
}
function tool(id: string, name: string, state: ToolState, at: number): AssistantContent {
  return {
    type: "tool",
    id,
    name,
    state,
    time: {
      created: at,
      ...(state.status !== "streaming" ? { ran: at + 200 } : {}),
      ...(state.status === "completed" || state.status === "error" ? { completed: at + 1800 } : {}),
    },
  };
}
function assistant(at: number, content: AssistantContent[], extra: Partial<AssistantMessage> = {}): AssistantMessage {
  return {
    id: msgID(at),
    type: "assistant",
    agent: "build",
    model: MODEL,
    content,
    cost: 0.08,
    tokens: fixtureTokens({ input: 4200, output: 610 }),
    time: { created: at, firstToken: at + 900, completed: at + 60_000 },
    finish: "stop",
    ...extra,
  };
}
function user(at: number, body: string): MessageInfo {
  return { id: msgID(at), type: "user", text: body, time: { created: at } };
}
function idle(at: number, outcome: "succeeded" | "failed" | "interrupted", error?: { type: string; message: string }): MessageInfo {
  return { id: msgID(at), type: "idle", outcome, ...(error ? { error } : {}), time: { created: at } };
}

/** A 1×1 PNG (synthetic). */
const TINY_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const MARKDOWN = `Here's the plan for hardening the dispatcher:

## What changes

1. **Backoff** gets full jitter, so retries from many deliveries don't line up.
2. **Dispatcher** stops after \`maxAttempts\` and records the last status.
3. Tests cover the cap and the jitter range.

- Keeps the public \`deliver()\` signature
- No new dependencies

\`\`\`ts
export function backoff(attempt: number): number {
  const base = Math.min(30_000, 2 ** attempt * 100);
  return Math.round(Math.random() * base);
}
\`\`\`

> Jitter trades a little average latency for far fewer thundering herds.`;

function longTimeline(now: number): MessageInfo[] {
  const start = now - 7 * 60 * MIN;
  const at = (minutes: number) => start + minutes * MIN;
  const list: MessageInfo[] = [];
  // Earlier history (12 short turns) so the timeline spans three pages of 20.
  const topics = [
    ["Where are webhook deliveries queued?", "In `src/queue/outbox.ts`: a table-backed outbox polled every second."],
    ["How many workers run the outbox?", "Four by default, set with `HARBOR_WORKERS`."],
    ["Is delivery order guaranteed?", "Per endpoint, yes: one in-flight delivery per endpoint at a time."],
    ["What happens on a 410?", "The endpoint is disabled and its pending deliveries are dropped."],
    ["Do we sign payloads?", "Yes, HMAC-SHA256 in the `X-Harbor-Signature` header."],
    ["Where is the signing key stored?", "Per endpoint, encrypted at rest; rotated from the admin API."],
    ["How long do we keep delivery logs?", "Thirty days, pruned nightly."],
    ["Can a customer replay a delivery?", "From the dashboard; it re-enqueues the stored payload."],
    ["What's the timeout per request?", "Ten seconds, then it counts as a failure."],
    ["Are retries logged?", "Each attempt is a row in `delivery_attempts`."],
    ["Which metrics exist today?", "Queue depth and delivery latency; nothing for retries yet."],
    ["Any alerts on queue depth?", "One: depth above 10k for five minutes pages on-call."],
  ];
  topics.forEach(([question, answer], index) => {
    const turnStart = start - (topics.length - index) * 20 * MIN;
    list.push(user(turnStart, question!));
    list.push(assistant(turnStart + 2000, [text(answer!)]));
    list.push(idle(turnStart + 70_000, "succeeded"));
  });
  // Turn 1: research, edit, test.
  list.push(user(at(0), "The webhook dispatcher retries in lockstep after an outage. Add jitter and tests."));
  list.push(
    assistant(at(0.2), [
      reasoning("The retry delay is deterministic per attempt, so every failed delivery wakes at the same instant. Full jitter fixes that.", at(0.2)),
      text("Let me look at how retries are scheduled."),
      tool(
        "call_fx_grep",
        "grep",
        fixtureCompleted(
          { pattern: "backoff\\(", path: "src" },
          "src/dispatch/dispatcher.ts:\n  Line 6:   await new Promise((resolve) => setTimeout(resolve, backoff(attempt)));\nsrc/dispatch/backoff.ts:\n  Line 1: export function backoff(attempt: number): number {",
          { matches: 2, truncated: false },
        ),
        at(0.4),
      ),
      tool(
        "call_fx_read",
        "read",
        fixtureCompleted(
          { path: "src/dispatch/backoff.ts" },
          "Read file src/dispatch/backoff.ts, lines 1-3\n1: export function backoff(attempt: number): number {\n2:   return Math.min(30_000, 2 ** attempt * 100);\n3: }",
        ),
        at(0.6),
      ),
      tool(
        "call_fx_glob",
        "glob",
        fixtureCompleted({ pattern: "test/**/*.test.ts" }, "test/backoff.test.ts\ntest/dispatcher.test.ts", { count: 2 }),
        at(0.7),
      ),
    ]),
  );
  list.push(
    assistant(at(1.5), [
      tool(
        "call_fx_todo1",
        "todowrite",
        fixtureCompleted(
          {
            todos: [
              { content: "Add full jitter to backoff()", status: "in_progress" },
              { content: "Cap dispatcher attempts", status: "pending" },
              { content: "Write tests for the jitter range", status: "pending" },
            ],
          },
          "3 todos",
        ),
        at(1.5),
      ),
      text(MARKDOWN),
      tool(
        "call_fx_edit",
        "edit",
        fixtureCompleted(
          {
            path: "src/dispatch/backoff.ts",
            oldString: "  return Math.min(30_000, 2 ** attempt * 100);",
            newString: "  const base = Math.min(30_000, 2 ** attempt * 100);\n  return Math.round(Math.random() * base);",
          },
          "Edit applied.",
          {
            files: [
              {
                file: "src/dispatch/backoff.ts",
                patch:
                  "--- a/src/dispatch/backoff.ts\n+++ b/src/dispatch/backoff.ts\n@@ -1,3 +1,4 @@\n export function backoff(attempt: number): number {\n-  return Math.min(30_000, 2 ** attempt * 100);\n+  const base = Math.min(30_000, 2 ** attempt * 100);\n+  return Math.round(Math.random() * base);\n }",
              },
            ],
          },
        ),
        at(2),
      ),
      tool(
        "call_fx_write",
        "write",
        fixtureCompleted(
          {
            path: "test/jitter.test.ts",
            content: 'import { backoff } from "../src/dispatch/backoff";\n\ntest("stays within the cap", () => {\n  for (let i = 0; i < 100; i++) expect(backoff(8)).toBeLessThanOrEqual(25_600);\n});\n',
          },
          "Wrote test/jitter.test.ts",
        ),
        at(2.5),
      ),
      tool(
        "call_fx_shell_ok",
        "shell",
        fixtureCompleted({ command: "bun test test/backoff.test.ts test/jitter.test.ts", workdir: FOLDERS.harbor }, "bun test v1.3\n\n test/backoff.test.ts:\n✓ caps at 30s\n test/jitter.test.ts:\n✓ stays within the cap\n\n 2 pass\n 0 fail", { exit: 0 }),
        at(3),
      ),
      tool(
        "call_fx_shell_fail",
        "shell",
        fixtureCompleted({ command: "bun run lint" }, "src/dispatch/dispatcher.ts:7:3  error  Unexpected recursion  no-restricted-syntax\n\n✖ 1 problem (1 error, 0 warnings)", { exit: 1 }),
        at(3.5),
      ),
      tool(
        "call_fx_todo2",
        "todowrite",
        fixtureCompleted(
          {
            todos: [
              { content: "Add full jitter to backoff()", status: "completed" },
              { content: "Cap dispatcher attempts", status: "in_progress" },
              { content: "Write tests for the jitter range", status: "completed" },
            ],
          },
          "3 todos",
        ),
        at(3.8),
      ),
      tool(
        "call_fx_subagent",
        "subagent",
        fixtureCompleted(
          { agent: "explore", description: "Find other callers of deliver()", prompt: "List every caller of deliver() and how it handles failures." },
          "Found 3 callers: billing/notify.ts, hooks/replay.ts and admin/resend.ts. Only replay.ts retries on its own.",
          { sessionID: "ses_fx_timeline_child" },
        ),
        at(4),
      ),
      tool(
        "call_fx_fetch",
        "webfetch",
        fixtureCompleted({ url: "https://example.com/blog/backoff-and-jitter" }, "# Backoff and jitter\n\nFull jitter: sleep = random(0, min(cap, base * 2^attempt)).", {}),
        at(4.5),
      ),
      tool(
        "call_fx_question",
        "question",
        {
          status: "completed",
          input: {
            questions: [
              {
                question: "Should replay.ts keep its own retry loop?",
                options: [{ label: "Remove it" }, { label: "Keep it" }],
              },
            ],
          },
          content: [{ type: "text", text: "User answered." }],
          metadata: { answers: [["Remove it"]] },
        },
        at(5),
      ),
      tool(
        "call_fx_tool_error",
        "read",
        {
          status: "error",
          input: { path: "src/dispatch/legacy.ts" },
          error: { type: "tool.execution", message: "File not found: src/dispatch/legacy.ts" },
        },
        at(5.5),
      ),
      text("Jitter is in, tests pass. Lint flags the recursive retry; I'll turn it into a loop next."),
    ]),
  );
  list.push(idle(at(7), "succeeded"));
  // Turn 2: provider failure.
  list.push(user(at(60), "Convert the recursion into a loop."));
  list.push(
    assistant(
      at(60.2),
      [text("Converting `deliver()` to a bounded loop…")],
      { finish: "error", error: { type: "provider.overloaded", message: "The model provider is overloaded. Try again in a moment." } },
    ),
  );
  list.push(idle(at(61), "failed", { type: "provider.overloaded", message: "The model provider is overloaded. Try again in a moment." }));
  // Compaction.
  list.push({
    id: msgID(at(120)),
    type: "compaction",
    reason: "auto",
    status: "completed",
    summary: "Added jitter to backoff(), wrote jitter tests, lint flagged recursion in deliver().",
    time: { created: at(120) },
  });
  // The user ran a shell command and switched agents.
  list.push({
    id: msgID(at(150)),
    type: "shell",
    shellID: "shl_fx_status",
    command: "git status --short",
    status: "exited",
    exit: 0,
    output: { output: " M src/dispatch/backoff.ts\n?? test/jitter.test.ts\n", cursor: 50, size: 50, truncated: false },
    time: { created: at(150), completed: at(150) + 300 },
  });
  list.push({ id: msgID(at(155)), type: "agent-switched", agent: "plan", previous: "build", time: { created: at(155) } });
  list.push({ id: msgID(at(156)), type: "agent-switched", agent: "build", previous: "plan", time: { created: at(156) } });
  // Turn 3: interrupted (the prompt carries an image and a text file).
  list.push({
    id: msgID(at(180)),
    type: "user",
    text: "Try again, and also add a metrics counter for retries. The dashboard sketch is attached.",
    files: [
      { data: TINY_PNG, mime: "image/png", name: "dashboard.png", source: { type: "inline" } },
      {
        data: btoa("retries_total{endpoint}\nretry_delay_ms{endpoint}\n"),
        mime: "text/plain",
        name: "metrics.txt",
        source: { type: "inline" },
      },
    ],
    time: { created: at(180) },
  });
  list.push(
    assistant(at(180.2), [
      reasoning("A loop with an attempt counter; emit a counter per retry.", at(180.2)),
      tool(
        "call_fx_shell_abort",
        "shell",
        { status: "error", input: { command: "bun test --watch" }, error: { type: "aborted", message: "Interrupted by the user" } },
        at(181),
      ),
    ]),
  );
  list.push(idle(at(182), "interrupted"));
  // Subagent notice in the parent.
  list.push({
    id: msgID(at(240)),
    type: "synthetic",
    text: '<background-result kind="subagent" id="ses_fx_timeline_child" state="completed">\nThe metrics counter is wired into deliver(); retries are counted per endpoint.\n</background-result>',
    description: "Add a retry metrics counter",
    metadata: { source: "subagent", childID: "ses_fx_timeline_child", hostID: "local", state: "completed" },
    time: { created: at(240) },
  });
  list.push({
    id: msgID(at(300)),
    type: "model-switched",
    model: { providerID: "anthropic", id: "claude-opus-5-5", variant: "high" },
    previous: MODEL,
    time: { created: at(300) },
  });
  // Turn 4: running now, waiting on the edit permission.
  list.push(user(now - 4 * MIN, "Finish the loop conversion and run the whole suite."));
  list.push(
    assistant(
      now - 4 * MIN + 1000,
      [
        reasoning("Replace recursion with `for (let attempt = 0; attempt <= max; attempt++)`. Then apply the jitter edit that still needs approval.", now - 4 * MIN + 1000),
        text("Rewriting `deliver()` as a loop. I need permission to edit the backoff module again."),
        tool(
          "call_fx_running",
          "edit",
          { status: "running", input: { path: "src/dispatch/backoff.ts" }, metadata: {} },
          now - 3 * MIN,
        ),
      ],
      { time: { created: now - 4 * MIN + 1000, firstToken: now - 4 * MIN + 2500 }, finish: undefined, cost: undefined, tokens: undefined },
    ),
  );
  return list;
}

function shortTurn(end: number, prompt: string, running: boolean): MessageInfo[] {
  const start = end - 5 * MIN;
  const list: MessageInfo[] = [user(start, prompt)];
  if (running) {
    list.push(
      assistant(start + 1000, [reasoning("Checking where the retry delay is computed.", start + 1000, false)], {
        time: { created: start + 1000 },
        finish: undefined,
      }),
    );
    return list;
  }
  list.push(
    assistant(start + 1000, [
      tool("call_fx_short_read", "read", fixtureCompleted({ path: "README.md" }, "Read file README.md, lines 1-3\n1: # Project\n2: \n3: Fixture."), start + 2000),
      text("Done. The short answer: the clock is read in local time but compared in UTC.\n\n- Use `Date.UTC` in the fixture\n- Freeze the clock in the test"),
    ]),
  );
  list.push(idle(end, "succeeded"));
  return list;
}

/** A finished turn whose assistant wrote a todo list: the session's tasks (the composer's Tasks pill, the Work column's Tasks section). */
export function fixtureTodoTurn(end: number, todos: { content: string; status: "pending" | "in_progress" | "completed" }[]): MessageInfo[] {
  const start = end - 5 * MIN;
  return [
    user(start, "Work through the plan."),
    assistant(start + 1000, [
      tool("call_fx_work_todo", "todowrite", fixtureCompleted({ todos }, `${todos.length} todos`), start + 2000),
      text("The plan is written down; I am working through it."),
    ]),
    idle(end, "succeeded"),
  ];
}

function retryTurn(now: number): MessageInfo[] {
  const start = now - 6 * MIN;
  return [
    user(start, "Regenerate the API client from openapi.yaml."),
    assistant(start + 1000, [text("Generating the client…")], {
      time: { created: start + 1000 },
      finish: undefined,
      retry: { attempt: 3, at: now + 40_000, error: { type: "provider.rate-limit", message: "Rate limited by the provider" } },
    }),
  ];
}

function failedTurn(end: number): MessageInfo[] {
  const start = end - 20 * MIN;
  return [
    user(start, "Upgrade the ORM to v7 and fix the compile errors."),
    assistant(start + 1000, [
      tool(
        "call_fx_failed_shell",
        "shell",
        fixtureCompleted({ command: "bun run build" }, "error TS2305: Module 'orm' has no exported member 'Repository'.", { exit: 2 }),
        start + 2000,
      ),
      text("The build fails on removed exports."),
    ], { finish: "error", error: { type: "provider.unknown", message: "The model stopped unexpectedly." } }),
    idle(end, "failed", { type: "provider.unknown", message: "The model stopped unexpectedly." }),
  ];
}

/** The second fixture host's sessions (shown as unknown once it goes offline). */
export function buildRemoteFixture(now = Date.now()): FixtureSnapshot {
  const base = buildFixture(now);
  const sessions = [
    session(fixtureIds.remoteA, "/home/ci/builds/ingest", "prj_ingest", "Nightly ingest backfill", {
      created: now - 5 * HOUR,
      updated: now - 1 * HOUR,
      idle: now - 1 * HOUR,
      viewed: now - 50 * MIN,
    }),
    session(fixtureIds.remoteB, "/home/ci/builds/ingest", "prj_ingest", "Profile the parser hot path", {
      created: now - 2 * DAY,
      updated: now - 30 * HOUR,
      idle: now - 30 * HOUR,
      viewed: now - 30 * HOUR,
    }),
  ];
  return {
    ...base,
    projects: [
      {
        id: "prj_ingest",
        canonical: "/home/ci/builds/ingest",
        vcs: "git",
        name: "ingest",
        time: { created: now - 30 * DAY, updated: now - HOUR, active: now - HOUR },
        sandboxes: [],
      },
    ],
    sessions,
    archived: [],
    active: [],
    messages: {},
    inbox: {},
    permissions: [],
    forms: [],
    edges: [],
    done: [],
    files: {},
    binaryFiles: {},
  };
}