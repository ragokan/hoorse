// The timeline's test fixtures: core's fixture Core with the ext fixtures (service status, automations) and
// a media session of this package (tool screenshots, a long prompt, a long sub-agent notice, several prompts
// for the outline and Find), the daemon's tool image route, and switches for the notices above the composer.
// Used by the timeline and session dev entries and their tests.
import { POOL_RESUME_NAME, POOL_RESUME_PROMPT } from "@hoorse/protocol/pool-resume";
import type { Core, FormInfo, MessageInfo, SessionInfo } from "../../../core";
import { createFixtureCore, fixtureIds, fixtureLink, fixtureTransport, FOLDERS } from "../../../core/fixtures/index";
import { withExtFixtures, type ExtFixtureHost } from "../../../core/ext/fixtures";
import { DEMAND_LIMITS } from "../../../core/events";
import { gradientPng } from "./png";

export const TIMELINE_FIXTURE_IDS = {
  /** Tool screenshots, a long prompt, a long sub-agent notice and six prompts. */
  media: "ses_tl_media",
  /** A turn whose shell call still runs (`LIVE_SHELL`'s output file). */
  liveShell: "ses_tl_live_shell",
  /** A reply longer than the render cap (`TimelineFixtureOptions.longReply` only). */
  longReply: "ses_tl_long_reply",
  /** A reply of Python, diff and TypeScript code blocks (`TimelineFixtureOptions.codeReply` only). */
  codeReply: "ses_tl_code_reply",
  /** A reply naming the fixture's `/review` command and `$frontend-design` skill (`TimelineFixtureOptions.hintReply` only). */
  hintReply: "ses_tl_hint_reply",
  /** One prompt and 20 tool steps of one still-running turn: the tail folds to a row or two, short of the viewport. */
  underfilledTurn: "ses_tl_underfilled",
  /** One prompt and one finished reply of 500 tool calls: one group of 500 once it opens (`TimelineFixtureOptions.toolGroup` only). */
  toolGroup: "ses_tl_tool_group",
  /** A user prompt with wide and tall screenshot attachments and a reply with tall Markdown screenshots (`TimelineFixtureOptions.thumbs` only). */
  thumbs: "ses_tl_thumbs",
} as const;

/**
 * `TIMELINE_FIXTURE_IDS.hintReply`'s reply: `review`
 * is a command and `frontend-design` a skill, each offered under its own sign only.
 */
export const HINT_REPLY =
  "[Run review](/review) and `/review`, then `$frontend-design`, [Use it]($frontend-design) and $frontend-design. " +
  "Not `/frontend-design`, `echo $frontend-design`, US$frontend-design, $review or `$review`.";

/** The last paragraph of `TIMELINE_FIXTURE_IDS.longReply`'s reply, past the 32,000-character render cap. */
export const LONG_REPLY_END = "That is the end of the retry audit.";

/** The running command of `TIMELINE_FIXTURE_IDS.liveShell` and its first output lines. */
export const LIVE_SHELL = {
  id: "shl_tl_live",
  command: "bun test --watch",
  output: "running 12 tests…\nbackoff.test.ts: 4 pass\n",
} as const;

const MIN = 60_000;
const MODEL = { providerID: "anthropic", id: "claude-sonnet-5-5" };

let seq = 0;
function msgID(at: number) {
  const value = BigInt(Math.floor(at)) * 0x1000n + BigInt(++seq % 4096);
  return `msg_${value.toString(16).padStart(12, "0").slice(-12)}tl${String(seq).padStart(12, "0")}`;
}

function user(at: number, text: string): MessageInfo {
  return { id: msgID(at), type: "user", text, time: { created: at } } as MessageInfo;
}

function assistant(at: number, content: unknown[]): MessageInfo {
  return {
    id: msgID(at),
    type: "assistant",
    agent: "build",
    model: MODEL,
    content,
    cost: 0.06,
    tokens: { input: 3800, output: 540, reasoning: 120, cache: { read: 21_000, write: 900 } },
    time: { created: at, firstToken: at + 800, completed: at + 40_000 },
    finish: "stop",
  } as unknown as MessageInfo;
}

function idle(at: number): MessageInfo {
  return { id: msgID(at), type: "idle", outcome: "succeeded", time: { created: at } } as MessageInfo;
}

export const MEDIA_IMAGES = {
  wide: gradientPng(240, 135, [52, 84, 160], [140, 70, 170]),
  tall: gradientPng(90, 180, [30, 120, 110], [200, 170, 60]),
  square: gradientPng(120, 120, [170, 60, 70], [240, 150, 80]),
};

/**
 * Stored originals (`media:<hash>`, a 64-digit hex hash) of the media session's last reply: one opens, one is
 * too large to open.
 */
export const STORED_IMAGES = { release: "a1".repeat(32), huge: "b2".repeat(32) } as const;

/** `TIMELINE_FIXTURE_IDS.thumbs`' two prompt screenshots as `media:<hash>` refs (`storedThumbs`). */
export const STORED_THUMBS = { wide: "c3".repeat(32), tall: "d4".repeat(32) } as const;

/** Long enough for "Show more" (well past 240 pt). */
export const LONG_PROMPT = [
  "Here is everything I found about the retry storm last night, please read it all before changing code:",
  "",
  JSON.stringify({ summary: "Endpoint retries within one second", requestIds: Array.from({ length: 8 }, (_, i) => `request-20261221-${i}`) }),
  "",
  ...Array.from({ length: 22 }, (_, index) => `- ${index + 1}. Endpoint ${String.fromCharCode(97 + (index % 26))} retried ${3 + (index % 5)} times within one second.`),
  "",
  "The last line says the jitter was missing on the fallback path.",
].join("\n");

/** A sub-agent notice longer than the short-message limit (collapsible). */
export const LONG_AGENT_NOTICE = [
  "Audit of the retry paths:",
  ...Array.from({ length: 12 }, (_, index) => `- path ${index + 1}: backoff ${index % 3 === 0 ? "missing jitter" : "ok"}`),
  "Recommendation: share one backoff helper.",
].join("\n");

function mediaMessages(now: number): MessageInfo[] {
  const at = (minutes: number) => now - 90 * MIN + minutes * MIN;
  const list: MessageInfo[] = [];
  list.push(user(at(0), "Capture the dashboard screenshots and check the jitter chart."));
  list.push(
    assistant(at(1), [
      {
        type: "tool",
        id: "call_tl_shots",
        name: "screenshot",
        state: {
          status: "completed",
          input: { url: "http://localhost:3000/dashboard" },
          content: [
            { type: "text", text: "Captured 3 screenshots." },
            { type: "file", mime: "image/png", uri: `data:image/png;base64,${MEDIA_IMAGES.wide}`, name: "dashboard.png" },
            { type: "file", mime: "image/png", uri: `data:image/png;base64,${MEDIA_IMAGES.tall}`, name: "mobile.png" },
            { type: "file", mime: "image/png", uri: `data:image/png;base64,${MEDIA_IMAGES.square}`, name: "chart.png" },
            { type: "text", text: "[media unavailable: heatmap.png (image/png)]" },
          ],
          metadata: {},
        },
        time: { created: at(1), ran: at(1) + 200, completed: at(1) + 1800 },
      },
      {
        type: "text",
        text: "Here are the dashboard screenshots. The jitter chart shows retries bunching at the top of each second.\n\n```ts\nconst delay = backoff(attempt) + jitter();\n```\n\nWithout jitter the fallback path retries in lockstep.",
      },
    ]),
  );
  list.push(idle(at(2)));
  list.push(user(at(10), LONG_PROMPT));
  list.push(assistant(at(11), [{ type: "text", text: "Read it. Two fixes: add jitter to the fallback path, and cap the attempts at five." }]));
  list.push(idle(at(12)));
  list.push({
    id: msgID(at(20)),
    type: "synthetic",
    text: `<background-result kind="subagent" id="ses_tl_media_child" state="completed">\n${LONG_AGENT_NOTICE}\n</background-result>`,
    description: "Audit retry paths",
    metadata: { source: "subagent", childID: "ses_tl_media_child", hostID: "local", state: "completed" },
    time: { created: at(20) },
  } as MessageInfo);
  const prompts = [
    "Summarize the retry jitter findings.",
    "Add the jitter to the fallback path.",
    "Run the dispatcher tests again.",
    "Write the changelog entry.",
  ];
  prompts.forEach((prompt, index) => {
    const start = at(30 + index * 12);
    list.push(user(start, prompt));
    const done = { type: "text", text: `Done: ${prompt.toLowerCase().replace(/\.$/, "")}.` };
    // The last reply attaches two stored originals (OpenCode keeps their bytes; one is too large to open).
    const stored = {
      type: "tool",
      id: "call_tl_stored",
      name: "screenshot",
      state: {
        status: "completed",
        input: { url: "http://localhost:3000/releases" },
        content: [
          { type: "file", mime: "image/png", uri: `media:${STORED_IMAGES.release}`, name: "release.png" },
          { type: "file", mime: "image/png", uri: `media:${STORED_IMAGES.huge}`, name: "capture.png" },
        ],
        metadata: {},
      },
      time: { created: start + MIN - 30_000, ran: start + MIN - 29_000, completed: start + MIN - 28_000 },
    };
    list.push(assistant(start + MIN, index === prompts.length - 1 ? [stored, done] : [done]));
    list.push(idle(start + 2 * MIN));
  });
  return list;
}

/** The reply of `TIMELINE_FIXTURE_IDS.thumbs`: three consecutive Markdown screenshots. */
export const THUMB_REPLY =
  "The blue icon is ready. On the iPad's dark icon style, the beta tile stays blue:\n\n![Tall iPad screenshot](test/fixtures/thumbs-tall.png)\n\n![Wide Mac screenshot](test/fixtures/thumbs-wide.png)\n\n![Android screenshot](test/fixtures/thumbs-wide.png)\n\nMac and Android are unchanged.";

function thumbsMessages(now: number, stored: boolean): MessageInfo[] {
  const start = now - 10 * MIN;
  const attachment = (name: "wide" | "tall") => ({
    ...(stored ? { uri: `media:${STORED_THUMBS[name]}`, bytes: atob(MEDIA_IMAGES[name]).length } : { data: MEDIA_IMAGES[name] }),
    mime: "image/png",
    source: { type: "inline" as const },
    name: `${name}.png`,
  });
  const prompt = {
    ...user(start, "Look at these screenshots."),
    files: [attachment("wide"), attachment("tall")],
  } as MessageInfo;
  return [prompt, assistant(start + 30_000, [{ type: "text", text: THUMB_REPLY }]), idle(start + 60_000)];
}

function liveShellMessages(now: number): MessageInfo[] {
  const start = now - 2 * MIN;
  const running = assistant(start + 2000, [
    {
      type: "tool",
      id: "call_tl_live_shell",
      name: "shell",
      state: { status: "running", input: { command: LIVE_SHELL.command }, metadata: { shellID: LIVE_SHELL.id } },
      time: { created: start + 2000, ran: start + 2200 },
    },
  ]) as unknown as { time: Record<string, number>; finish?: string };
  delete running.time.completed;
  delete running.finish;
  return [user(start, "Run the tests in watch mode."), running as unknown as MessageInfo];
}

/**
 * One prompt and 20 assistant tool steps of the turn that is still running (no closing idle):
 * the initial page (20) holds only steps, which fold to a single row, so the chat is shorter
 * than the viewport and older history can only arrive by an underfilled fill.
 */
/** One prompt, then one reply of 500 finished bash calls: the reply's calls fold into one group. */
function toolGroupMessages(now: number): MessageInfo[] {
  const start = now - 20 * MIN;
  const calls = Array.from({ length: 500 }, (_, i) => {
    const at = start + 1000 + i * 100;
    return {
      type: "tool",
      id: `call_tl_group_${i}`,
      name: "bash",
      state: { status: "completed", input: { command: `check ${i + 1}` }, output: "ok", metadata: {} },
      time: { created: at, ran: at + 10, completed: at + 20 },
    };
  });
  return [user(start, "Run the 500 checks."), assistant(start + 1000, calls)];
}

function underfilledMessages(now: number): MessageInfo[] {
  const start = now - 30 * MIN;
  const steps = Array.from({ length: 20 }, (_, i) => {
    const at = start + (i + 1) * 1000;
    const step = assistant(at, [
      {
        type: "tool",
        id: `call_tl_underfilled_${i}`,
        name: "bash",
        state: { status: "running", input: { command: `step ${i + 1}` }, metadata: {} },
        time: { created: at, ran: at + 100 },
      },
    ]) as unknown as { time: Record<string, number>; finish?: string };
    delete step.time.completed;
    delete step.finish;
    return step as unknown as MessageInfo;
  });
  return [user(start, "Underfilled fixture prompt: load my older history."), ...steps];
}

function longReplyMessages(now: number): MessageInfo[] {
  const start = now - 20 * MIN;
  const paragraph = (index: number) =>
    `${index + 1}. The dispatcher retries a failed delivery with exponential backoff, doubling the delay each time up to a ceiling of thirty seconds. Without jitter every worker that failed in the same second retries in the same second, so the fallback path sees the load arrive in waves.`;
  const text = [...Array.from({ length: 130 }, (_, index) => paragraph(index)), LONG_REPLY_END].join("\n\n");
  return [user(start, "Audit every retry path."), assistant(start + MIN, [{ type: "text", text }]), idle(start + 2 * MIN)];
}

const CODE_REPLY = [
  "The policy, the patch and the helper:",
  "",
  "```python",
  "@dataclass",
  "class Policy:",
  "    attempts: int = 5  # the default",
  "",
  "    def delay(self, n: int) -> float:",
  "        return min(30.0, 2 ** n) if n > 0 else 0.0",
  "```",
  "",
  "```diff",
  "- const delay = backoff(attempt);",
  "+ const delay = backoff(attempt) + jitter();",
  "```",
  "",
  "```ts",
  "// Retries with exponential backoff and jitter.",
  "export async function retry<T>(task: () => Promise<T>, attempts = 5): Promise<T> {",
  "  for (let attempt = 0; ; attempt++) {",
  "    try {",
  "      return await task();",
  "    } catch (error) {",
  "      if (attempt >= attempts) throw error;",
  "      await sleep(backoff(attempt) + Math.random() * 100);",
  "    }",
  "  }",
  "}",
  'const label = "done";',
  "```",
].join("\n");

function hintReplyMessages(now: number): MessageInfo[] {
  const start = now - 12 * MIN;
  return [user(start, "How do I check the design?"), assistant(start + MIN, [{ type: "text", text: HINT_REPLY }]), idle(start + 2 * MIN)];
}

function codeReplyMessages(now: number): MessageInfo[] {
  const start = now - 15 * MIN;
  return [user(start, "Show the retry policy and helper."), assistant(start + MIN, [{ type: "text", text: CODE_REPLY }]), idle(start + 2 * MIN)];
}

/** The long question `TimelineFixtureOptions.longQuestion` asks: four paragraphs, three options with descriptions. */
export const LONG_QUESTION = {
  id: "frm_tl_long",
  title: "Caching rollout",
  first: "Which approach should I implement first?",
  last: "Which approach should I implement first, given that the next traffic peak is expected on Monday?",
  description: [
    "The search service caches results per instance, and last week's incident suggests that is no longer enough.",
    "During the 14:00 peak, 38% of queries missed the cache because the load balancer spread repeat queries across all six instances, and p95 latency climbed from 120 ms to 840 ms. A shared Redis cache would fix the hit rate, but it adds a network hop of about 2 ms and another service for the on-call rotation to own.",
    "There is also a middle path: keep the in-process LRU and route requests by a hash of the normalized query, so each instance sees the same queries again. That needs a change to the ingress config and a rollout plan for the hash ring.",
    "Which approach should I implement first, given that the next traffic peak is expected on Monday?",
  ].join("\n\n"),
  options: [
    { value: "redis", label: "Shared Redis cache", description: "Best hit rate; one more service to run, about 2 ms per lookup" },
    { value: "hash", label: "Hash-routed LRU", description: "No new service; needs the ingress change and a careful rollout" },
    { value: "both", label: "Both, staged", description: "Hash routing before Monday, Redis the week after" },
  ],
} as const;

/** The question card from the user's weight feedback: two titled tabs, a long prompt, two options with descriptions. */
export const WEIGHT_CARD: FormInfo = {
  id: "frm_tl_weights",
  sessionID: fixtureIds.needsAnswer,
  title: "Icon",
  metadata: { kind: "question" },
  fields: [
    {
      key: "q0",
      type: "string",
      title: "Icon line weight",
      description:
        "The icon files are ready (contact sheet: `assets/contact-sheet.png`). The horse you picked has a thinner line than the old icon (5.7% vs 7.5% of the icon). The bottom row of the sheet shows the same horse at the old weight. Which line?",
      options: [
        { value: "thin", label: "As picked, thinner (Recommended)", description: "Exactly the drawing you chose; lighter and more elegant at dock size, a bit faint at 16 px." },
        { value: "heavy", label: "Heavier, like the old icon", description: "Same horse, 33% thicker line; reads better at 16-32 px (Finder lists, notifications), bolder in the dock." },
      ],
      custom: true,
    },
    {
      key: "q1",
      type: "string",
      title: "Beta badge",
      options: [
        { value: "blue", label: "Blue", description: "A blue BETA corner on the icon" },
        { value: "none", label: "None", description: "The plain icon" },
      ],
    },
  ],
};

/** The folder-wide form `TimelineFixtureOptions.globalForm` sends (`sessionID: "global"`, harbor's folder). */
export const GLOBAL_FORM = { id: "frm_tl_global", title: "Workspace setup", question: "Which workspace should the MCP server use?" } as const;

/** The patch `TimelineFixtureOptions.longEdit` gives the docked edit permission: one changed line longer than a phone is wide. */
export const LONG_EDIT_PATCH = [
  "--- a/src/dispatch/backoff.ts",
  "+++ b/src/dispatch/backoff.ts",
  "@@ -1,4 +1,4 @@",
  " export function backoff(attempt: number): number {",
  '-  const url = "https://hooks.example.com/dispatch/retry?queue=billing&region=eu-west-1&max=30000&jitter=none&source=backoff.ts&env=production&owner=platform";',
  '+  const url = "https://hooks.example.com/dispatch/retry?queue=billing&region=eu-west-1&max=30000&jitter=full&source=backoff.ts&env=production&owner=platform&trace=on";',
  "   return attempt;",
  " }",
  "",
].join("\n");

export interface TimelineFixtureOptions {
  /** The question session (`fixtureIds.needsAnswer`) asks `LONG_QUESTION` in place of its caching question. */
  longQuestion?: boolean;
  /** The question session asks that many yes/no questions ("Is step N done?"), as one form with a numbered chip each. */
  manyQuestions?: number;
  /** The question session asks one yes/no question per title, in place of its caching question. */
  questionTitles?: string[];
  /** The question session asks `WEIGHT_CARD`: two titled tabs, a long prompt, two options with descriptions. */
  weightCard?: boolean;
  /**
   * A session asks a short question (`FakeTransport.askQuestion`, "Which option should I take?") `after` ms after the
   * fixture is made; tests on a manual clock choose when.
   */
  askQuestion?: { sessionID: string; after: number; title?: string; options?: { value: string; label: string }[] };
  /** The edit permission docked in `fixtureIds.longTimeline` changes one long line (`LONG_EDIT_PATCH`). */
  longEdit?: boolean;
  /** The shell permission (`per_fx_migration`) saves a long list of patterns for Allow always, past one line. */
  longSave?: boolean;
  /** A folder-wide form (an MCP server's, `GLOBAL_FORM`) arrives `after` ms after the fixture is made. */
  globalForm?: { after: number };
  /** Adds `TIMELINE_FIXTURE_IDS.codeReply`: a reply of code blocks (native highlighting's device check). */
  codeReply?: boolean;
  /** Adds `TIMELINE_FIXTURE_IDS.longReply`: a reply past the render cap (the Mac caps it; iOS and Android don't). */
  longReply?: boolean;
  /** Adds `TIMELINE_FIXTURE_IDS.hintReply`: a reply naming a command and a skill (`HINT_REPLY`). */
  hintReply?: boolean;
  /** Adds `TIMELINE_FIXTURE_IDS.underfilledTurn`: one prompt behind 20 steps of a running turn. */
  underfilledTurn?: boolean;
  /** Adds `TIMELINE_FIXTURE_IDS.toolGroup`: one reply of 500 tool calls (a group of 500 once opened). */
  toolGroup?: boolean;
  /** Adds `TIMELINE_FIXTURE_IDS.thumbs`: a screenshot prompt and a reply of tall Markdown screenshots. */
  thumbs?: boolean;
  /** With `thumbs`: the prompt's screenshots come as `media:<hash>` refs, their bytes on the host (`media_blob` on). */
  storedThumbs?: boolean;
  /** Sessions with an automatic Claude resume scheduled (`Usage limited · resumes automatically at …`). */
  poolResume?: string[];
  /** Folders `location.get` reports as gone. */
  missingFolders?: string[];
  /** Routes that fail with a message (`"GET /api/location"` → `"…"`). */
  failures?: Record<string, string>;
  /** The local host starts offline (its Retry brings it online). */
  offline?: boolean;
  /**
   * The local host starts offline and stays so: no retry reaches it, the route's focus retry
   * (`retryRouteHost`, which on the web runs as the route opens) nor the gate's Retry.
   */
  unreachable?: boolean;
  /** Sessions with a staged revert. */
  revert?: string[];
  /** The OpenCode service: `older` runs a version below the minimum (the warning banner); `stopped` is down. */
  service?: "older" | "stopped";
  /** The tunnel reports OpenCode's version as unsupported, with this message (`HostStore.versionMismatch`). */
  versionMismatch?: string;
  /**
   * Leases `DEMAND_LIMITS.sessions` other sessions on the local host first, so a screen's own lease is
   * refused (`phase: "error"`, "Select at most …").
   */
  fullLeases?: boolean;
}

export interface TimelineFixture {
  core: Core;
  ext: ExtFixtureHost;
  now: number;
}

/** A fixture Core for the timeline and session pages. Call before anything reads the hosts. */
export function createTimelineFixture(options: TimelineFixtureOptions = {}): TimelineFixture {
  const now = Date.now();
  const core = createFixtureCore({ now });
  const ext = withExtFixtures(core, { now }).get("local")!;
  const fake = fixtureTransport(core);
  const link = fixtureLink(core);

  const template = fake.sessions.get(fixtureIds.longTimeline)!;
  const media: SessionInfo = {
    ...template,
    id: TIMELINE_FIXTURE_IDS.media,
    title: "Dashboard screenshots",
    location: { directory: FOLDERS.aurora },
    time: { created: now - 95 * MIN, updated: now - 10 * MIN },
  };
  delete (media as { parentID?: string }).parentID;
  fake.sessions.set(media.id, media);
  fake.timelines.set(media.id, { messages: mediaMessages(now), pending: [], info: media });
  const liveShell: SessionInfo = {
    ...media,
    id: TIMELINE_FIXTURE_IDS.liveShell,
    title: "Watch the tests",
    time: { created: now - 3 * MIN, updated: now - MIN },
  };
  fake.sessions.set(liveShell.id, liveShell);
  fake.timelines.set(liveShell.id, { messages: liveShellMessages(now), pending: [], info: liveShell });
  // Its shell call is still running, so the session is active (the composer's background offer needs it).
  fake.active.add(liveShell.id);
  fake.shells.set(LIVE_SHELL.id, {
    status: "running",
    command: LIVE_SHELL.command,
    time: { started: now - 2 * MIN },
    file: "/tmp/shl_tl_live.log",
    output: LIVE_SHELL.output,
  });

  if (options.codeReply) {
    const codeReply: SessionInfo = { ...media, id: TIMELINE_FIXTURE_IDS.codeReply, title: "Retry helper", time: { created: now - 15 * MIN, updated: now - 13 * MIN } };
    fake.sessions.set(codeReply.id, codeReply);
    fake.timelines.set(codeReply.id, { messages: codeReplyMessages(now), pending: [], info: codeReply });
  }
  if (options.hintReply) {
    const hintReply: SessionInfo = { ...media, id: TIMELINE_FIXTURE_IDS.hintReply, title: "Design check", time: { created: now - 12 * MIN, updated: now - 10 * MIN } };
    fake.sessions.set(hintReply.id, hintReply);
    fake.timelines.set(hintReply.id, { messages: hintReplyMessages(now), pending: [], info: hintReply });
  }
  if (options.toolGroup) {
    const group: SessionInfo = { ...media, id: TIMELINE_FIXTURE_IDS.toolGroup, title: "500 checks", time: { created: now - 21 * MIN, updated: now - 19 * MIN } };
    fake.sessions.set(group.id, group);
    fake.timelines.set(group.id, { messages: toolGroupMessages(now), pending: [], info: group });
  }
  if (options.thumbs) {
    const thumbs: SessionInfo = { ...media, id: TIMELINE_FIXTURE_IDS.thumbs, title: "Icon screenshots", location: { directory: FOLDERS.harbor }, time: { created: now - 10 * MIN, updated: now - 9 * MIN } };
    fake.sessions.set(thumbs.id, thumbs);
    fake.timelines.set(thumbs.id, { messages: thumbsMessages(now, !!options.storedThumbs), pending: [], info: thumbs });
    if (options.storedThumbs) for (const name of ["wide", "tall"] as const) fake.media.set(STORED_THUMBS[name], { mime: "image/png", data: MEDIA_IMAGES[name] });
    const png = (data: string) => Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
    fake.data.binaryFiles = {
      ...(fake.data.binaryFiles ?? {}),
      [`${FOLDERS.harbor}/test/fixtures/thumbs-tall.png`]: png(MEDIA_IMAGES.tall),
      [`${FOLDERS.harbor}/test/fixtures/thumbs-wide.png`]: png(MEDIA_IMAGES.wide),
    };
  }
  if (options.underfilledTurn) {
    const underfilled: SessionInfo = { ...media, id: TIMELINE_FIXTURE_IDS.underfilledTurn, title: "Underfilled turn", time: { created: now - 30 * MIN, updated: now - MIN } };
    fake.sessions.set(underfilled.id, underfilled);
    fake.timelines.set(underfilled.id, { messages: underfilledMessages(now), pending: [], info: underfilled });
  }
  if (options.longReply) {
    const longReply: SessionInfo = { ...media, id: TIMELINE_FIXTURE_IDS.longReply, title: "Retry audit", time: { created: now - 20 * MIN, updated: now - 18 * MIN } };
    fake.sessions.set(longReply.id, longReply);
    fake.timelines.set(longReply.id, { messages: longReplyMessages(now), pending: [], info: longReply });
  }

  for (const id of options.revert ?? []) {
    const info = fake.sessions.get(id);
    const messages = fake.timelines.get(id)?.messages ?? [];
    const target = messages.findLast((message) => message.type === "user");
    if (info && target) fake.sessions.set(id, { ...info, revert: { messageID: target.id } } as SessionInfo);
  }
  if (options.longQuestion)
    fake.forms = fake.forms.map((form) =>
      form.sessionID === fixtureIds.needsAnswer
        ? ({
            id: LONG_QUESTION.id,
            sessionID: fixtureIds.needsAnswer,
            title: LONG_QUESTION.title,
            metadata: { kind: "question" },
            fields: [
              {
                key: "q0",
                type: "string",
                title: LONG_QUESTION.title,
                description: LONG_QUESTION.description,
                options: LONG_QUESTION.options.map((option) => ({ ...option })),
                custom: true,
              },
              {
                key: "q1",
                type: "string",
                title: "Ship window",
                description: "When should it ship?",
                options: [
                  { value: "friday", label: "Friday" },
                  { value: "monday", label: "Monday morning" },
                ],
              },
            ],
          } as FormInfo)
        : form,
    );
  if (options.weightCard)
    fake.forms = fake.forms.map((form) => (form.sessionID === fixtureIds.needsAnswer ? WEIGHT_CARD : form));
  if (options.manyQuestions || options.questionTitles)
    fake.forms = fake.forms.map((form) =>
      form.sessionID === fixtureIds.needsAnswer
        ? ({
            id: "frm_tl_many",
            sessionID: fixtureIds.needsAnswer,
            title: "Rollout checklist",
            metadata: { kind: "question" },
            fields: Array.from({ length: options.questionTitles?.length ?? options.manyQuestions! }, (_, index) => ({
              key: `q${index}`,
              type: "string",
              title: options.questionTitles?.[index] ?? `Is step ${index + 1} done?`,
              options: [
                { value: "yes", label: "Yes" },
                { value: "no", label: "No" },
              ],
            })),
          } as FormInfo)
        : form,
    );
  if (options.longSave) {
    const request = fake.permissions.find((entry) => entry.id === "per_fx_migration");
    if (request)
      request.save = [
        "psql -f migrations/0042_billing_v2.sql *",
        "psql -h db.internal.example.com -U billing_migrator *",
        "pg_dump --schema=billing_v2 --file=backups/pre-billing-v2.dump *",
        "psql -c 'vacuum analyze billing.*' *",
      ];
  }
  if (options.longEdit) {
    const request = fake.permissions.find((entry) => entry.id === "per_fx_edit");
    if (request) request.metadata = { files: [{ file: "src/dispatch/backoff.ts", patch: LONG_EDIT_PATCH }] };
  }
  if (options.askQuestion) {
    const { sessionID, after, title, options: choices } = options.askQuestion;
    setTimeout(() => fake.askQuestion(sessionID, title, choices), after);
  }
  if (options.globalForm) {
    const form = {
      id: GLOBAL_FORM.id,
      sessionID: "global",
      title: GLOBAL_FORM.title,
      metadata: { kind: "mcp" },
      fields: [{ key: "workspace", type: "string", title: "Workspace", description: GLOBAL_FORM.question }],
    } as FormInfo;
    setTimeout(() => {
      fake.forms = [...fake.forms, form];
      fake.emit("form.created", { form }, { location: { directory: FOLDERS.harbor } });
    }, options.globalForm.after);
  }
  for (const directory of options.missingFolders ?? []) fake.setFolderMissing(directory);
  for (const [route, message] of Object.entries(options.failures ?? {})) fake.failures.set(route, new Error(message));
  if (options.offline) link.setStatus("offline");
  if (options.unreachable) {
    link.setStatus("offline");
    link.retry = () => {};
  }
  for (const sessionID of options.poolResume ?? []) {
    ext.automations.push({
      id: `aut_tl_resume_${sessionID}`,
      name: POOL_RESUME_NAME,
      projectID: media.projectID,
      sessionID,
      directory: fake.sessions.get(sessionID)?.location.directory ?? FOLDERS.aurora,
      trigger: { type: "at", at: now + 42 * MIN } as never,
      tz: "UTC",
      action: { type: "prompt", prompt: POOL_RESUME_PROMPT, to: { session: sessionID } } as never,
      status: "active",
      nextDueAt: Date.UTC(2026, 11, 6, 14, 30),
      runCount: 0,
      time: { created: now - MIN, updated: now - MIN },
    });
  }
  if (options.service === "older") fake.openCodeVersion = "2.1.0";
  if (options.service === "stopped") fake.openCodeVersion = null;
  if (options.versionMismatch) fake.setVersionMismatch(options.versionMismatch);
  if (options.fullLeases)
    core.host("local")!.lease({ sessions: Array.from({ length: DEMAND_LIMITS.sessions }, (_, index) => `ses_tl_lease_${index}`) });

  // Stored originals (`media:<hash>`): one can be read, one is refused as too large to open.
  fake.media.set(STORED_IMAGES.release, { mime: "image/png", data: MEDIA_IMAGES.square });
  fake.media.set(STORED_IMAGES.huge, { mime: "image/png", data: MEDIA_IMAGES.wide });
  fake.tooLargeMedia.add(STORED_IMAGES.huge);
  return { core, ext, now };
}
