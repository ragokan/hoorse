// Dev entry for the composer and new-session packages: the shell over the fixture Core with a dev
// session screen (the session's messages, then the Composer) and the New session screen.
//   nsh build src/features/composer/dev/Entry.tsx -o .nsh/composer-out
// Storage "@hoorse:dev/composer-route" picks the route: "session:<id>" (default the idle session),
// "new" or "new:<draftId>". Every host call is recorded in Storage "@hoorse:dev/composer-calls" (method, path, query,
// body with long strings cut) for the tests. Core's FakeTransport answers the host calls.
// Storage "@hoorse:dev/composer-fail-cancels" (a count) fails
// that many inbox cancels first (Queue first's cleanup Retry). Storage "@hoorse:dev/composer-catalog"
// = "extended" adds older Claude releases (with release dates, so they fold) and Opus 5.5's Flex
// and Fast speed tiers to the model catalog, and a "Reviewer" Agent (build and plan are modes, which
// the model picker does not list). = "long" adds a "Bulk" provider of 300 models (the picker's long-list
// fixture: "Bulk Model 001" … "Bulk Model 300", ids bulk-model-001 …). = "providers" is "extended" with a second
// OpenAI and OpenDesign model and five more providers (OpenCode Go 2, Mistral 2, xAI 2, Groq 1, Together 1): 8 in the rail
// (the picker's height). = "five" is the user's own list: AI Gateway 1, Claude Agent 3, OpenAI 2, OpenCode API 1,
// OpenCode Go 2, OpenDesign 2 (the picker's rail width). = "ai-gateway" is "extended" with the AI Gateway, `aigateway/deepseek-v4.1-flash`. Core's ext fixtures answer config and MCP. Storage
// "@hoorse:dev/composer-shells" (JSON [{ sessionID, title }]) starts background shells at launch.
// "@hoorse:dev/composer-jobs" (JSON [FakeJob with ageMs in place of time]) adds those jobs at launch, started ageMs ago.
// "@hoorse:dev/composer-btw" (JSON array of "empty" | { "error": string }) scripts that many session.generate
// answers ("empty": OpenCode's 200 with no text; { "error" }: its 503 ServiceUnavailableError message) before
// the fixture's own answer: ["empty"] empties the first /btw answer and lets a Retry answer.
// Storage "@hoorse:dev/composer-hash" (JSON { gh?, repos?, items, resolveDelayMs?, oldPlugin? }) answers the `#` list
// (`work.search`) and a send's lookup (`work.resolve`) from `items`, newest first, as the plugin would: `repos` is how many
// GitHub repositories the folder holds (default 1), `gh` the host's gh status,
// `oldPlugin` makes both methods refuse as an older plugin does.
// Storage "@hoorse:dev/composer-slow-read" (milliseconds): each folder file read takes that long.
// Storage "@hoorse:dev/composer-diff": "events" (a button changes the branch diff, another touches an
// ignored file), "not-git", or "busy" (the diff answers in 400 ms while the working tree changes and
// filesystem.changed arrives every 150 ms). Storage "@hoorse:dev/composer-script-job" (JSON { sessionID, after?,
// codeLines?, outputLines?, outputTotal?, readFails? }) runs a Code Mode script in that session: the execute call that started it, `after`
// replies after it (`readFails`: the history reads that page back for it fail), its running job; a button ends it with the notice OpenCode adds (outputLines log lines; with outputTotal
// the notice ends as OpenCode's does when it cuts a long output: the line that names the file the whole output went to).
// Storage "@hoorse:dev/composer-subagent-models" (JSON [{ title?, agent?, model: { providerID, id, variant? } }])
// replaces the parent session's fixture subagents with those rows (each a real fixture child on that model).
import { cleanup, effect, host, mount, signal, Storage, Text, View } from "nsh";
import type { HashItem } from "@hoorse/protocol/work";
import { addFileToChat, navigate, HoorseApp, registerScreen, route, runSessionAction, shellHosts, type ScreenProps } from "../../../app";
import { Button } from "../../../ui";
import type { AssistantMessage, Core, MessageInfo, OpenCodeCall, OpenCodeCallResult, SessionInfo } from "../../../core";
import { useCore } from "../../../core";
import { createFixtureCore, FakeCallError, type FakeJob, FOLDERS, fixtureIds, fixtureLink, fixtureTokens, fixtureTransport } from "../../../core/fixtures";
import { withExtFixtures } from "../../../core/ext/fixtures";
import { registerNewSessionFeature } from "../../new-session";
import { registerAddProjectFeature } from "../../add-project";
import { Composer, prepareNewSessionDraft } from "..";

export const ROUTE_KEY = "@hoorse:dev/composer-route";
export const CALLS_KEY = "@hoorse:dev/composer-calls";
export const SHELLS_KEY = "@hoorse:dev/composer-shells";
export const JOBS_KEY = "@hoorse:dev/composer-jobs";
export const FAIL_CANCELS_KEY = "@hoorse:dev/composer-fail-cancels";
/** The route the shell shows, as JSON (where a control navigated: Settings routes are not remembered). */
export const SHOWN_ROUTE_KEY = "@hoorse:dev/composer-shown-route";
export const CATALOG_KEY = "@hoorse:dev/composer-catalog";
export const SESSION_ACTIONS_KEY = "@hoorse:dev/composer-session-actions";
const PANE_WIDTH_KEY = "@hoorse:dev/composer-pane-width";
const DIFF_KEY = "@hoorse:dev/composer-diff";
const SUBAGENT_JOB_KEY = "@hoorse:dev/composer-subagent-job";
// = a session id: that session has a running subagent job (not a background task; tracks.test.tsx).
const SUBAGENT_TASK_KEY = "@hoorse:dev/composer-subagent-task";
// A chat's title: it sends the working session a message that waits in the queue.
const PEER_KEY = "@hoorse:dev/composer-peer";
// "<childID>" or "<childID>:permission": a subagent of that child, still working or asking for a permission.
const GRANDCHILD_KEY = "@hoorse:dev/composer-grandchild";
// = JSON [{ title?, agent?, model: { providerID, id, variant? } }]: replaces the parent's fixture subagents
// with these rows (the session's reported model), e.g. one per provider for the provider-label tests.
const SUBAGENT_MODELS_KEY = "@hoorse:dev/composer-subagent-models";
// = JSON { sessionID, measured, limit, compactionTrigger? }: the window OpenCode reports for that session.
const CONTEXT_KEY = "@hoorse:dev/composer-context";
// "session" | "prompt".
const FAIL_CREATE_KEY = "@hoorse:dev/composer-fail-create";
const BTW_KEY = "@hoorse:dev/composer-btw";
const HASH_KEY = "@hoorse:dev/composer-hash";
// Milliseconds a fail-create refusal is delayed (leaving the launcher while Create is pending).
const FAIL_CREATE_DELAY_KEY = "@hoorse:dev/composer-fail-create-delay";
const BLOCKING_SHELL_KEY = "@hoorse:dev/composer-blocking-shell";
const FAIL_BACKGROUND_KEY = "@hoorse:dev/composer-background-fail";
const FAIL_STOP_KEY = "@hoorse:dev/composer-job-stop-fail";
/** The first call of the plugin method (or, from a "/", the GET path) named here is refused (the failure states). */
const REFUSE_ONCE_KEY = "@hoorse:dev/composer-refuse-once";
const SCRIPT_JOB_KEY = "@hoorse:dev/composer-script-job";
/** A fixture project id whose icon becomes a square data URI (the project icon picker tests). */
const PROJECT_ICON_KEY = "@hoorse:dev/composer-project-icon";
const PROJECT_ICON_SVG = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="#0d9488"/><circle cx="16" cy="16" r="7" fill="#ffffff"/></svg>')}`;
const SCRIPT_JOB_ID = "cm_fx_script";
/** A line of the script: the tests look for these. */
const scriptLine = (index: number) => `const step${index} = await tools.delegation.models({ query: "fixture-${index}" });`;
/** A line the finished script logged. */
const scriptLogLine = (index: number) => `log ${index} ${"x".repeat(70)}`;
/** What OpenCode 2.5.1 ends a cut output with (a real notice; see U3's probe). */
const scriptCutLine = (shown: number, total: number) => `[showing lines 1-${shown} of ${total} (last line cut); full output saved to /tmp/opencode/tool-output/tool_fx_script]`;
let scriptFixture: { sessionID: string; outputLines: number; outputTotal?: number; started: number } | null = null;
let failCancels = 0;
let failCreate: string | null = null;
let failCreateDelay = 0;
let extendedCatalog = false;
let aiGatewayCatalog = false;
let longCatalog = false;
let manyProviders = false;
let fiveProviders = false;
let agentReadFixture: string | null = null;
let missingCatalogFolder = false;
const MODEL_CATALOG = "/api/rpc/opencode-improved/catalog.model.list";
const AGENT_CATALOG = "/api/rpc/opencode-improved/catalog.agent.list";
let sessionActions = false;
let paneWidth: number | undefined;
let diffFixture: string | null = null;
const DIFF_EVENTS = ["filesystem.changed", "vcs.branch.updated", "rpc.opencode-improved.worktree.changed", null] as const;

const DAY = 86_400_000;
const RELEASED = { sonnet55: Date.UTC(2026, 8, 1), opus55: Date.UTC(2026, 8, 1), opus46: Date.UTC(2026, 1, 5), sonnet46: Date.UTC(2026, 1, 17), opus41: Date.UTC(2025, 7, 5) };

const REVIEWER = {
  id: "reviewer",
  name: "Reviewer",
  description: "Reviews the working tree",
  mode: "primary",
  color: "#e6a23c",
  model: { providerID: "anthropic", id: "claude-opus-5-5", variant: "high" },
};

/** OpenDesign (open-design.ai), as in `opendesign/glm-5.4`: the extended catalog only. */
const OPENDESIGN = { id: "opendesign", name: "OpenDesign" };
const OPENDESIGN_MODEL = {
  id: "deepseek-v4.1-flash",
  providerID: "opendesign",
  name: "DeepSeek V4.1 Flash",
  family: "deepseek",
  enabled: true,
  variants: [],
  limit: { context: 1_048_000, output: 393_216 },
};

/** The AI Gateway, as in `aigateway/deepseek-v4.1-flash` (the OpenCode config's provider name): the "ai-gateway" catalog only. */
const AI_GATEWAY = { id: "aigateway", name: "AI Gateway" };
const AI_GATEWAY_MODEL = {
  id: "deepseek-v4.1-flash",
  providerID: "aigateway",
  name: "DeepSeek V4.1 Flash",
  family: "deepseek",
  enabled: true,
  variants: [],
  limit: { context: 1_048_000, output: 393_216 },
};

/** "providers": five more providers, a second OpenAI and OpenDesign model (see above). */
const MORE_PROVIDERS = [
  { id: "opencode-go", name: "OpenCode Go" },
  { id: "mistral", name: "Mistral" },
  { id: "xai", name: "xAI" },
  { id: "groq", name: "Groq" },
  { id: "together", name: "Together" },
];
const MORE_MODELS = [
  ["openai", "gpt-5.5-mini", "GPT-5.5 Mini"],
  ["opendesign", "glm-5.4", "GLM 5.4"],
  ["opencode-go", "kimi-k3", "Kimi K3"],
  ["opencode-go", "glm-5.4", "GLM 5.4"],
  ["mistral", "mistral-large-3", "Mistral Large 3"],
  ["mistral", "codestral-3", "Codestral 3"],
  ["xai", "grok-5", "Grok 5"],
  ["xai", "grok-5-mini", "Grok 5 Mini"],
  ["groq", "llama-5-70b", "Llama 5 70B"],
  ["together", "qwen-4-coder", "Qwen 4 Coder"],
].map(([providerID, id, name]) => ({ id, providerID, name, family: id, enabled: true, variants: [], limit: { context: 200_000, output: 32_000 } }));

/** "five": the user's providers (see above); Anthropic shows as Claude Agent. */
const FIVE_PROVIDERS = [
  AI_GATEWAY,
  { id: "opencode-api", name: "OpenCode API" },
  { id: "opencode-go", name: "OpenCode Go" },
  OPENDESIGN,
];
const FIVE_MODELS = [
  ["aigateway", "deepseek-v4.1-flash", "DeepSeek V4.1 Flash"],
  ["openai", "gpt-5.5-mini", "GPT-5.5 Mini"],
  ["opencode-api", "big-pickle", "Big Pickle"],
  ["opencode-go", "kimi-k3", "Kimi K3"],
  ["opencode-go", "glm-5.4", "GLM 5.4"],
  ["opendesign", "glm-5.4", "GLM 5.4"],
].map(([providerID, id, name]) => ({ id, providerID, name, family: id, enabled: true, variants: [], limit: { context: 200_000, output: 32_000 } }));

/** The long catalog's provider and its 300 models (see "long" above). */
const BULK_PROVIDER = { id: "bulk", name: "Bulk" };
const BULK_MODELS = Array.from({ length: 300 }, (_, index) => {
  const number = String(index + 1).padStart(3, "0");
  return {
    id: `bulk-model-${number}`,
    providerID: "bulk",
    name: `Bulk Model ${number}`,
    family: "bulk",
    enabled: true,
    variants: [],
    limit: { context: 200_000, output: 32_000 },
    time: { released: RELEASED.sonnet55 },
  };
});

/** The extended catalog: dates on the current releases, older ones beside them, speed tiers, OpenDesign. */
function extendModels(models: Record<string, unknown>[]): Record<string, unknown>[] {
  const dated = models.map((model) => {
    if (model.id === "claude-sonnet-5-5") return { ...model, time: { released: RELEASED.sonnet55 } };
    if (model.id === "claude-opus-5-5") return { ...model, time: { released: RELEASED.opus55 }, cost: [{ input: 5 }] };
    return model;
  });
  const anthropic = (id: string, name: string, family: string, released: number, extra: Record<string, unknown> = {}) => ({
    id,
    providerID: "anthropic",
    name,
    family,
    enabled: true,
    variants: [{ id: "low" }, { id: "high" }],
    limit: { context: 200_000, output: 32_000 },
    time: { released },
    ...extra,
  });
  return [
    ...dated,
    OPENDESIGN_MODEL,
    anthropic("claude-opus-4-6", "Claude Opus 4.6", "claude-opus", RELEASED.opus46),
    anthropic("claude-opus-4-1", "Claude Opus 4.1", "claude-opus", RELEASED.opus41),
    anthropic("claude-sonnet-4-6", "Claude Sonnet 4.6", "claude-sonnet", RELEASED.sonnet46),
    anthropic("claude-opus-5-5-fast", "Claude Opus 5.5 Fast", "claude-opus", RELEASED.opus55 + DAY, {
      cost: [{ input: 30 }],
      experimental: { speed: { base: "claude-opus-5-5", id: "fast", faster: true } },
    }),
    anthropic("claude-opus-5-5-flex", "Claude Opus 5.5 Flex", "claude-opus", RELEASED.opus55 + DAY, {
      cost: [{ input: 2.5 }],
      experimental: { speed: { base: "claude-opus-5-5", id: "flex", faster: false } },
    }),
  ];
}

const SHELL_OUTPUT = Array.from({ length: 12 }, (_, index) => `[dev] request ${index + 1} served in ${12 + index} ms`).join("\n");

function json(data: unknown, status = 200): OpenCodeCallResult {
  return { status, headers: { "content-type": "application/json" }, body: { encoding: "json", data } };
}

/** One-shot failures for testing retries. */
function devFailure(input: OpenCodeCall): OpenCodeCallResult | null {
  const { method, path } = input;
  // The dev switch: the first cancels fail; the rest go to the fixture's inbox.
  if (method === "DELETE" && /^\/api\/session\/[^/]+\/inbox\/[^/]+$/.test(path) && failCancels > 0) {
    failCancels--;
    return json({ name: "UnknownError", data: { message: "The inbox is busy." } }, 500);
  }
  if (method === "POST" && ((failCreate === "session" && path === "/api/session") || (failCreate === "prompt" && path.endsWith("/prompt")))) {
    const message = failCreate === "session" ? "Session creation failed." : "First prompt was refused.";
    failCreate = null;
    return json({ name: "UnknownError", data: { message } }, 500);
  }
  return null;
}

interface HashFixture {
  gh?: "ok" | "missing" | "signed-out";
  repos?: number;
  items: HashItem[];
  /** Not open (closed, merged, or older than the list holds): a whole typed number finds them, as the plugin's own read does. */
  unlisted?: HashItem[];
  resolveDelayMs?: number;
  /** The plugin predates `work.search` and `work.resolve`: both refuse with OpenCode's unknown-method error. */
  oldPlugin?: boolean;
}

/** The plugin's `work.search` and `work.resolve` over fixed items: a number's start or a title's part matches, the exact number first. */
function installHashFixture(core: Core, fixture: HashFixture) {
  const repos = fixture.repos ?? 1;
  const gh = fixture.gh ?? "ok";
  fixtureTransport(core).addRpcHandler(async (method, input) => {
    if (fixture.oldPlugin && (method === "work.search" || method === "work.resolve")) {
      throw new FakeCallError(400, {
        _tag: "RpcError",
        type: "rpc.method_not_found",
        message: `Unknown RPC method: opencode-improved.${method}`,
      });
    }
    if (method === "work.search") {
      if (gh !== "ok") return { output: { gh, repos: 0, searched: 0, failed: 0, items: [] } };
      const query = String(input?.query ?? "").trim().toLowerCase();
      const whole = /^[1-9]\d*$/.test(query) ? Number(query) : undefined;
      const read = fixture.unlisted?.filter((item) => item.number === whole) ?? [];
      const items = [...fixture.items, ...read]
        .filter((item) => (query === "" ? true : /^\d+$/.test(query) ? String(item.number).startsWith(query) : item.title.toLowerCase().includes(query)))
        .toSorted((a, b) => Number(b.number === whole) - Number(a.number === whole));
      return { output: { gh, repos, searched: repos, failed: 0, items } };
    }
    if (method === "work.resolve") {
      if (fixture.resolveDelayMs) await new Promise((resolve) => setTimeout(resolve, fixture.resolveDelayMs));
      if (gh !== "ok") return { output: { gh, repos: 0, complete: false, refs: {} } };
      const refs: Record<string, HashItem[]> = {};
      for (const number of (input?.numbers ?? []) as number[]) {
        const found = [...fixture.items, ...(fixture.unlisted ?? [])].filter((item) => item.number === number);
        if (found.length) refs[String(number)] = found;
      }
      return { output: { gh, repos, complete: true, refs } };
    }
    return undefined;
  });
}

function cut(value: unknown): unknown {
  // 320 keeps a framed /btw prompt (the no-tools side-question instruction and its question) whole.
  if (typeof value === "string") return value.length > 320 ? `${value.slice(0, 320)}…` : value;
  if (Array.isArray(value)) return value.map(cut);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, cut(entry)]));
  return value;
}

function recordCalls(core: Core) {
  const transport = fixtureTransport(core);
  const call = transport.call.bind(transport);
  const log: unknown[] = [];
  transport.call = async (input: OpenCodeCall) => {
    if (!(input.method === "GET" && input.path.startsWith("/api/rpc"))) {
      log.push(cut({ method: input.method, path: input.path, query: input.query, body: input.body }));
      void Storage.setItem(CALLS_KEY, JSON.stringify(log.slice(-120)));
    }
    const answer = devFailure(input);
    if (answer) {
      if (failCreateDelay > 0) {
        // Leave the launcher halfway through the delay, as a user navigating away while Create
        // is pending would: the failure then lands on a screen that is gone.
        setTimeout(() => navigate({ kind: "session", hostId: "local", sessionId: "ses_fx_idle" }, { replace: true }), failCreateDelay / 2);
        await new Promise((resolve) => setTimeout(resolve, failCreateDelay));
      }
      return answer;
    }
    if (input.path === AGENT_CATALOG) {
      if (missingCatalogFolder && input.query?.["location[directory]"] === FOLDERS.aurora) {
        throw Object.assign(new Error("Fixture: project directory was deleted."), { code: "folder_missing" });
      }
      if (agentReadFixture === "delayed") await new Promise((resolve) => setTimeout(resolve, 600));
      if (agentReadFixture === "pending") await new Promise<never>(() => {});
      if (agentReadFixture === "offline") return json({ message: "Agent catalog unavailable." }, 503);
    }
    const result = await call(input);
    if (fiveProviders && result.body?.encoding === "json") {
      const data = result.body.data as { output: { data: Record<string, unknown>[] } };
      if (input.path === MODEL_CATALOG) return json({ output: { data: [...data.output.data, OPENDESIGN_MODEL, ...FIVE_MODELS] } });
      if (input.path === "/api/rpc/opencode-improved/catalog.provider.list") {
        const providers = data.output.data.map((provider) => (provider.id === "anthropic" ? { ...provider, name: "Claude Agent" } : provider));
        return json({ output: { data: [...providers, ...FIVE_PROVIDERS] } });
      }
    }
    if ((extendedCatalog || longCatalog) && input.path === MODEL_CATALOG && result.body?.encoding === "json") {
      const data = result.body.data as { output: { data: Record<string, unknown>[] } };
      const models = extendedCatalog ? extendModels(data.output.data) : data.output.data;
      return json({ output: { data: longCatalog ? [...models, ...BULK_MODELS] : manyProviders ? [...models, ...MORE_MODELS] : aiGatewayCatalog ? [...models, AI_GATEWAY_MODEL] : models } });
    }
    if (extendedCatalog && input.path === AGENT_CATALOG && result.body?.encoding === "json") {
      const data = result.body.data as { output: { data: Record<string, unknown>[] } };
      return json({ output: { data: [...data.output.data, REVIEWER] } });
    }
    if ((extendedCatalog || longCatalog) && input.path === "/api/rpc/opencode-improved/catalog.provider.list" && result.body?.encoding === "json") {
      const data = result.body.data as { output: { data: { id: string }[] } };
      const providers = extendedCatalog ? [...data.output.data, OPENDESIGN, ...(aiGatewayCatalog ? [AI_GATEWAY] : [])] : data.output.data;
      return json({ output: { data: longCatalog ? [...providers, BULK_PROVIDER] : manyProviders ? [...providers, ...MORE_PROVIDERS] : providers } });
    }
    return result;
  };
}

/** The dev session screen: the session's user messages (what was sent), then the composer. */
function DevSessionScreen(props: ScreenProps<"session">) {
  const core = useCore();
  const host = core.host(props.route.hostId);
  const timeline = host?.openSession(props.route.sessionId);
  cleanup(() => timeline?.release());
  const reply = () => timeline?.messages().findLast((message) => message.type === "assistant");
  let diffChange = 0;
  let editedDeletions = 0;
  let committedDeletions = 0;
  async function forkTranscript() {
    const boundary = reply();
    const session = host?.session(props.route.sessionId);
    if (!boundary || !session || !host) return;
    const result = await runSessionAction(props.route, "Preparing transcript", async () => {
      const { file } = await host.forkTranscript(session.id, boundary.id);
      return prepareNewSessionDraft({
        hostId: props.route.hostId,
        folder: session.location.directory,
        attachments: [file],
        setup: { agent: REVIEWER.id, model: REVIEWER.model, permissions: [{ action: "*", resource: "*", effect: "ask" }] },
      });
    });
    if (result.ok) navigate(result.value);
  }
  const addToChat = (selection: { kind: "whole_file" } | { kind: "line_range"; startLine: number; endLine: number }) => {
    const folder = shellHosts().sessionFolder(props.route.hostId, props.route.sessionId);
    if (folder) addFileToChat({ hostId: props.route.hostId, folder, sessionId: props.route.sessionId }, "README.md", { selection });
  };
  const texts = () =>
    (timeline?.messages() ?? []).flatMap((message) => {
      const entry = message as { type?: string; text?: unknown };
      return entry.type === "user" && typeof entry.text === "string" ? [entry.text] : [];
    });
  return (
    <View class="flex-1 bg-surface0" testID="dev-session-screen">
      {/* Add to chat as Files' menu asks it (addFileToChat over the session's folder); at the top, clear of
          the tracks bar that floats over the space above the composer. */}
      <View class="flex-row flex-wrap gap-2 px-6 pt-4">
        <Button variant="outline" size="sm" testID="dev-add-to-chat" onPress={() => addToChat({ kind: "whole_file" })}>
          Add README.md to chat
        </Button>
        <Button
          variant="outline"
          size="sm"
          testID="dev-add-lines-to-chat"
          onPress={() => addToChat({ kind: "line_range", startLine: 1, endLine: 1 })}
        >
          Add README.md line 1 to chat
        </Button>
        <If when={scriptFixture}>
          {(fixture) => (
            <Button
              variant="outline"
              size="sm"
              testID="dev-finish-script"
              onPress={() => {
                const fake = fixtureTransport(core);
                const lines = Array.from({ length: fixture().outputLines }, (_, index) => scriptLogLine(index + 1));
                const total = fixture().outputTotal;
                const logs = (total ? [...lines, scriptCutLine(fixture().outputLines, total)] : lines).join("\n");
                fake.emit("session.synthetic", {
                  sessionID: fixture().sessionID,
                  text: `<background-result kind="codemode" id="${SCRIPT_JOB_ID}" state="completed">\n{"done":true}\n\nLogs:\n${logs}\n</background-result>`,
                  description: "Script",
                  metadata: { source: "codemode", jobID: SCRIPT_JOB_ID, state: "completed" },
                });
                fake.updateJob(SCRIPT_JOB_ID, { status: "completed", time: { started: fixture().started, completed: Date.now() } });
              }}
            >
              Finish the script
            </Button>
          )}
        </If>
        <If when={sessionActions}>
          <Button
            variant="outline"
            size="sm"
            testID="dev-rewind-error"
            onPress={() => {
              void runSessionAction(props.route, "Rewinding", async () => {
                throw new Error("Could not rewind to that message.");
              });
            }}
          >
            Simulate rewind failure
          </Button>
          <Button variant="outline" size="sm" testID="dev-fork-transcript" disabled={!reply()} onPress={() => void forkTranscript()}>
            Fork with transcript
          </Button>
        </If>
        <If when={diffFixture === "events"}>
          <Button
            testID="dev-change-diff"
            variant="outline"
            size="sm"
            onPress={() => {
              const directory = host?.session(props.route.sessionId)?.location.directory;
              if (!directory) return;
              const fake = fixtureTransport(core);
              const event = DIFF_EVENTS[diffChange];
              diffChange = Math.min(diffChange + 1, DIFF_EVENTS.length);
              // A file edit (its event, or none) changes the working tree; a branch or worktree
              // event comes with commits the working tree's status doesn't show.
              const repo = fake.git.repo(directory);
              if (event === "filesystem.changed" || !event) {
                editedDeletions += 10;
                repo.working = [
                  ...repo.working.filter((file) => file.file !== "edited.txt"),
                  { file: "edited.txt", additions: 1050, deletions: editedDeletions, patch: "", status: "modified" },
                ];
              } else {
                committedDeletions += 10;
                repo.committed = [{ file: "committed.txt", additions: 0, deletions: committedDeletions, patch: "", status: "modified" }];
              }
              if (event) fake.emit(event, {}, { location: { directory } });
            }}
          >
            Change branch diff
          </Button>
          <Button
            testID="dev-touch-folder"
            variant="outline"
            size="sm"
            onPress={() => {
              // An ignored file changed: the event comes, the working tree's status stays.
              const directory = host?.session(props.route.sessionId)?.location.directory;
              if (directory) fixtureTransport(core).emit("filesystem.changed", {}, { location: { directory } });
            }}
          >
            Touch ignored file
          </Button>
        </If>
      </View>
      <View class="flex-1 gap-2 p-6" testID="dev-session-messages">
        <Text class="text-foreground-muted">{host?.session(props.route.sessionId)?.title ?? props.route.sessionId}</Text>
        <Each of={texts()}>{(text) => <Text class="text-foreground">{`› ${text()}`}</Text>}</Each>
      </View>
      <View class="pb-4" style={paneWidth ? { width: paneWidth, alignSelf: "center" } : undefined}>
        <Composer
          hostId={props.route.hostId}
          sessionId={props.route.sessionId}
          dock={
            <View class="rounded-(--radius-legacy-8) border border-border bg-surface1 px-3 py-2" testID="dev-dock">
              <Text class="text-foreground-muted">Dock slot (the timeline's permission and question cards)</Text>
            </View>
          }
        />
      </View>
    </View>
  );
}

registerScreen("session", DevSessionScreen);
// The add-project flow's overlay, which the New session form's Add project opens.
registerAddProjectFeature();

// The second host ("Build box") goes offline: the New session host picker lists it with its dot.
const core = createFixtureCore();
registerNewSessionFeature(core);
withExtFixtures(core);
recordCalls(core);
// A test ends a step (`session.step.ended`, its tokens) or a turn (`session.execution.succeeded`, with the window OpenCode then reports):
// `app.host.send("dev.composer-step-ended", { sessionID, tokens, cost })` (`cost`: the session's total after it), `app.host.send("dev.composer-turn-ended", { sessionID, window })`.
host.on("dev.composer-step-ended", (payload) => {
  const { sessionID, tokens, cost } = (payload ?? {}) as { sessionID?: string; tokens?: Record<string, unknown>; cost?: number };
  const fake = fixtureTransport(core);
  if (sessionID) fake.emit("session.step.ended", { sessionID, finish: "stop", cost: 0, tokens }, { location: fake.sessions.get(sessionID)?.location });
  if (sessionID && cost !== undefined) fake.emit("session.usage.updated", { sessionID, cost, tokens });
});
host.on("dev.composer-turn-ended", (payload) => {
  const { sessionID, window } = (payload ?? {}) as { sessionID?: string; window?: { measured: number; limit: number; compactionTrigger?: number } };
  if (!sessionID) return;
  const fake = fixtureTransport(core);
  if (window) fake.contextWindows.set(sessionID, window);
  fake.emit("session.execution.succeeded", { sessionID }, { location: fake.sessions.get(sessionID)?.location });
});
// A test moves a subagent's actual model as OpenCode's provider fallback does (`session.model.selected`):
// `app.host.send("dev.composer.hold", { method })` holds the next call of that plugin RPC until
// `app.host.send("dev.composer.release")`.
let release: (() => void) | undefined;
host.on("dev.composer.hold", (payload) => {
  const { method } = payload as { method: string };
  const gate = new Promise<void>((resolve) => (release = resolve));
  const fake = fixtureTransport(core);
  const remove = fake.addRoute(async (call, next) => {
    if (call.path !== `/api/rpc/opencode-improved/${method}`) return undefined;
    remove();
    await gate;
    return next();
  });
});
host.on("dev.composer.release", () => release?.());
// The local host drops (its folder search and command list fail, as a real one's do) and comes back:
// `app.host.send("dev.composer-link", { status: "offline" | "online" })`.
let restoreLink: (() => void) | undefined;
host.on("dev.composer-link", (payload) => {
  const { status } = payload as { status: "offline" | "online" };
  restoreLink?.();
  restoreLink = status === "online" ? undefined : fixtureTransport(core).addRoute(async (call, next) => {
    if (call.path !== "/api/fs/find" && call.path !== "/api/command") return next();
    throw new FakeCallError(503, { message: "The host is not connected." }, "The host is not connected.");
  });
  fixtureLink(core, "local").setStatus(status);
});
// `app.host.send("dev.composer-subagent-model", { sessionID, model })`.
host.on("dev.composer-subagent-model", (payload) => {
  const { sessionID, model } = (payload ?? {}) as { sessionID?: string; model?: { providerID: string; id: string; variant?: string } };
  if (!sessionID || !model) return;
  fixtureTransport(core).emit("session.model.selected", { sessionID, model });
});
// The dev switches are read before the first screen opens.
const flags = Promise.all([
  Storage.getItem(FAIL_CANCELS_KEY)
    .catch(() => null)
    .then((value) => (failCancels = Number(value ?? 0))),
  Storage.getItem("@hoorse:dev/composer-agent-read").then((value) => (agentReadFixture = value)),
  Storage.getItem("@hoorse:dev/composer-missing-catalog-folder").then((value) => (missingCatalogFolder = value === "true")),
  Storage.getItem("@hoorse:dev/composer-pref-write").then((value) => {
    if (value !== "reject") return;
    const setItem = Storage.setItem.bind(Storage);
    Storage.setItem = async (key, text) => {
      if (key === "@hoorse:new-session-preferences") throw new Error("Fixture: preferences storage is full.");
      await setItem(key, text);
    };
  }),
  Storage.getItem("@hoorse:dev/composer-stale-catalog").then(async (value) => {
    if (value !== "true") return;
    const catalog = core.host("local")!.catalog(FOLDERS.aurora);
    await catalog.refresh();
    const initialRead = catalog.modelsVerifiedAt();
    const readVerification = catalog.modelsVerifiedAt;
    // Age the boot-time verification while allowing a new catalog refresh to replace it.
    Object.defineProperty(catalog, "modelsVerifiedAt", { value: () => {
      const current = readVerification();
      return current === initialRead ? (current ?? 0) - 61_000 : current;
    } });
  }),
  Storage.getItem(FAIL_CREATE_KEY).then((value) => (failCreate = value)),
  Storage.getItem(BTW_KEY)
    .catch(() => null)
    .then((value) => {
      if (value) fixtureTransport(core).generateScript.push(...(JSON.parse(value) as Array<"empty" | { error: string }>));
    }),
  Storage.getItem(CONTEXT_KEY)
    .catch(() => null)
    .then((value) => {
      if (!value) return;
      const fake = fixtureTransport(core);
      const { sessionID, ...window } = JSON.parse(value) as { sessionID: string; measured: number; limit: number; compactionTrigger?: number };
      fake.contextWindows.set(sessionID, window);
    }),
  Storage.getItem(HASH_KEY)
    .catch(() => null)
    .then((value) => {
      if (value) installHashFixture(core, JSON.parse(value) as HashFixture);
    }),
  Storage.getItem(FAIL_CREATE_DELAY_KEY).then((value) => (failCreateDelay = Number(value ?? 0))),
  Storage.getItem("@hoorse:dev/composer-slow-read").then((value) => {
    if (!value) return;
    const transport = fixtureTransport(core);
    const readFile = transport.readFile.bind(transport);
    transport.readFile = async (...args: Parameters<typeof readFile>) => {
      await new Promise((resolve) => setTimeout(resolve, Number(value)));
      return readFile(...args);
    };
  }),
  Storage.getItem(SUBAGENT_JOB_KEY).then((sessionID) => {
    if (!sessionID) return;
    const fake = fixtureTransport(core);
    fake.addJob({ id: "job_fx_code", kind: "codemode", status: "running", sessionID, time: { started: Date.now() } });
  }),
  Storage.getItem(PEER_KEY).then((sender) => {
    if (!sender) return;
    const preview = "The migration is merged: rebase before you go on.";
    fixtureTransport(core).emit("session.inbox.enqueued", {
      sessionID: fixtureIds.working,
      inboxID: "msg_peer_queued",
      item: {
        type: "synthetic",
        delivery: "queue",
        payload: { text: preview, description: sender, metadata: { source: "opencode-improved.peer", fromSessionID: "ses_fx_review", preview } },
      },
    });
  }),
  Storage.getItem(GRANDCHILD_KEY).then((value) => {
    if (!value) return;
    const fake = fixtureTransport(core);
    const [parentID, asks] = value.split(":");
    const parent = fake.sessions.get(parentID!)!;
    const id = "ses_fx_grandchild";
    const info = { ...parent, id, parentID, title: "Check the retry budget" };
    fake.sessions.set(id, info);
    fake.emit("session.created", { sessionID: id, info }, { location: info.location });
    if (!asks) return void fake.emit("session.execution.started", { sessionID: id });
    const request = { id: "per_fx_grandchild", sessionID: id, action: "shell", resources: ["bun test retry"] };
    fake.permissions.push(request);
    fake.emit("permission.asked", request);
  }),
  Storage.getItem(SUBAGENT_TASK_KEY).then((sessionID) => {
    if (!sessionID) return;
    fixtureTransport(core).addJob({
      id: "job_fx_subagent", kind: "subagent", status: "running", sessionID, title: "Audit the retry path",
      childSessionID: "ses_fx_child_running", agent: "general", description: "Audit the retry path", time: { started: Date.now() },
    });
  }),
  Storage.getItem(SUBAGENT_MODELS_KEY).then(async (value) => {
    if (!value) return;
    const rows = JSON.parse(value) as { title?: string; agent?: string; model: { providerID: string; id: string; variant?: string } }[];
    const fake = fixtureTransport(core);
    const parent = fake.sessions.get(fixtureIds.parent);
    if (!parent) return;
    for (const id of [fixtureIds.childRunning, fixtureIds.childDone]) {
      fake.sessions.delete(id);
      fake.timelines.delete(id);
      fake.active.delete(id);
    }
    fake.data.edges = fake.data.edges.filter((edge) => edge.parentSessionID !== fixtureIds.parent);
    rows.forEach((row, index) => {
      const id = `ses_fx_subagent_${index + 1}`;
      const info: SessionInfo = {
        id,
        parentID: parent.id,
        projectID: parent.projectID,
        agent: row.agent ?? "general",
        model: row.model,
        cost: 0,
        tokens: fixtureTokens(),
        outcome: "succeeded",
        time: { created: parent.time.created + index + 1, updated: parent.time.updated, idle: parent.time.updated },
        title: row.title ?? `Subagent ${index + 1}`,
        location: parent.location,
      };
      fake.sessions.set(id, info);
      fake.timelines.set(id, { messages: [], pending: [], info });
      fake.data.edges.push({ parentSessionID: parent.id, sessionID: id, operationID: `op_fx_subagent_${index + 1}` });
    });
    await core.host("local")?.sync();
  }),
  Storage.getItem(PROJECT_ICON_KEY).then(async (id) => {
    if (!id) return;
    const project = fixtureTransport(core).data.projects.find((row) => row.id === id);
    if (project) project.icon = { ...project.icon, url: PROJECT_ICON_SVG };
    await core.host("local")?.sync();
  }),
  Storage.getItem(SCRIPT_JOB_KEY).then((value) => {
    if (!value) return;
    const { sessionID, after = 0, codeLines = 6, outputLines = 3, outputTotal, readFails } = JSON.parse(value) as { sessionID: string; after?: number; codeLines?: number; outputLines?: number; outputTotal?: number; readFails?: boolean };
    const fake = fixtureTransport(core);
    if (readFails) {
      fake.addRoute((call) => {
        if (call.method === "GET" && call.query?.limit === "100" && /^\/api\/session\/[^/]+\/message$/.test(call.path))
          throw new FakeCallError(503, { error: { code: "unavailable", message: "History unavailable." } });
        return undefined;
      });
    }
    const timeline = fake.timelines.get(sessionID);
    if (!timeline) return;
    const added: MessageInfo[] = [];
    const started = Date.now() - 20 * 60_000;
    scriptFixture = { sessionID, outputLines, outputTotal, started };
    const code = Array.from({ length: codeLines }, (_, index) => scriptLine(index + 1)).join("\n");
    const model = { providerID: "anthropic", id: "claude-sonnet-5-5" };
    added.push({
      id: "msg_fx_script_call",
      type: "assistant",
      agent: "build",
      model,
      content: [
        {
          type: "tool",
          id: "prt_fx_script",
          name: "execute",
          state: {
            status: "completed",
            input: { code, background: true },
            content: [{ type: "text", text: `Script ${SCRIPT_JOB_ID} started in the background. Its result will arrive as a <background-result> message, even after you end your turn.` }],
            metadata: { jobID: SCRIPT_JOB_ID },
          },
          time: { created: started, ran: started, completed: started },
        },
      ],
      finish: "tool-calls",
      time: { created: started, completed: started },
    });
    // Replies after the call push it out of the newest messages the screen loads (20).
    for (let index = 0; index < after; index++) {
      const at = started + (index + 1) * 1000;
      added.push({ id: `msg_fx_script_after_${String(index).padStart(3, "0")}`, type: "assistant", agent: "build", model, content: [{ type: "text", text: `Reply ${index}` }], finish: "stop", time: { created: at, completed: at } });
    }
    fake.timelines.set(sessionID, { ...timeline, messages: [...timeline.messages, ...added] });
    fake.addJob({ id: SCRIPT_JOB_ID, kind: "codemode", status: "running", sessionID, title: "Code Mode script", time: { started } });
  }),
  Storage.getItem(BLOCKING_SHELL_KEY).then((value) => {
    if (!value) return;
    // "true" is the original fixture (a shell that started 4 s ago); JSON sets the session,
    // clock age, tool name, permission state and a delayed completion for the offer tests. `script` runs a Code Mode
    // script as OpenCode's job instead (`false`: one that runs as no job); `permission` leaves a request for it pending;
    // `alsoShell` adds a started shell beside it.
    const config: { sessionID?: string; ageMs?: number; startedAt?: number; name?: string; shellID?: string | null; completeAfterMs?: number; script?: boolean; permission?: boolean; alsoShell?: boolean } =
      value === "true" ? {} : JSON.parse(value);
    const sessionID = config.sessionID ?? fixtureIds.working;
    const fake = fixtureTransport(core);
    const messages = fake.timelines.get(sessionID)?.messages;
    const reply = messages?.findLast((message): message is AssistantMessage => message.type === "assistant" && !message.time.completed);
    if (!reply) return;
    const started = config.startedAt ?? Date.now() - (config.ageMs ?? 4_000);
    const shellID = config.shellID === undefined ? "shl_fx_blocking" : config.shellID;
    reply.content.push({
      type: "tool", id: "prt_fx_blocking", name: config.script === undefined ? (config.name ?? "shell") : "execute",
      state:
        config.script === undefined
          ? { status: "running", input: { command: "sleep 10" }, metadata: shellID === null ? {} : { shellID } }
          : {
              status: "running",
              input: { code: 'await tools.shell({ command: "sleep 10" });' },
              metadata: { toolCalls: [{ tool: "shell", status: "running", input: { command: "sleep 10" } }], ...(config.script ? { background: true } : {}) },
            },
      time: { created: started, ran: started },
    });
    if (config.alsoShell)
      reply.content.push({
        type: "tool", id: "prt_fx_blocking_shell", name: "shell",
        state: { status: "running", input: { command: "sleep 10" }, metadata: { shellID: "shl_fx_blocking_also" } },
        time: { created: started, ran: started },
      });
    if (config.permission)
      fake.permissions.push({ id: "per_fx_blocking", sessionID, action: "shell", resources: ["sleep 10"], metadata: {}, message: "Run sleep 10?" });
    if (config.completeAfterMs !== undefined) {
      setTimeout(() => {
        fake.emit("session.tool.success", {
          sessionID, assistantMessageID: reply.id, id: "prt_fx_blocking",
          content: [{ type: "text", text: "Command finished." }], metadata: { exit: 0 }, executed: true,
        });
      }, config.completeAfterMs);
    }
  }),
  Storage.getItem(FAIL_BACKGROUND_KEY).then((value) => {
    if (value !== "true") return;
    fixtureTransport(core).addRoute((call) => {
      if (call.method === "POST" && /^\/api\/session\/[^/]+\/background$/.test(call.path))
        throw new FakeCallError(409, { error: { code: "busy", message: "Backgrounding was refused." } });
      return undefined;
    });
  }),
  Storage.getItem(FAIL_STOP_KEY).then((value) => {
    if (value !== "true") return;
    fixtureTransport(core).addRoute((call) => {
      if (call.method === "POST" && /^\/api\/experimental\/job\/[^/]+\/cancel$/.test(call.path))
        throw new FakeCallError(409, { error: { code: "busy", message: "The job refused to stop." } });
      return undefined;
    });
  }),
  Storage.getItem(REFUSE_ONCE_KEY).then((refuse) => {
    if (!refuse) return;
    let refused = false;
    const refusal = () => {
      if (refused) return false;
      refused = true;
      return true;
    };
    const refuseOnce = () => new FakeCallError(409, { error: { code: "busy", message: "The host refused this request." } });
    if (refuse.startsWith("/")) {
      fixtureTransport(core).addRoute((call) => {
        if (call.method === "GET" && call.path === refuse && refusal()) throw refuseOnce();
        return undefined;
      });
    } else {
      fixtureTransport(core).addRpcHandler((method) => {
        if (method === refuse && refusal()) throw refuseOnce();
        return undefined;
      });
    }
  }),
  Storage.getItem(JOBS_KEY).then((value) => {
    const jobs = value ? (JSON.parse(value) as (FakeJob & { ageMs?: number })[]) : [];
    for (const { ageMs = 0, ...job } of jobs) fixtureTransport(core).addJob({ ...job, time: { started: Date.now() - ageMs } });
  }),
  Storage.getItem(SHELLS_KEY).then((value) => {
    const shells = value ? (JSON.parse(value) as { sessionID: string; title?: string }[]) : [];
    const fake = fixtureTransport(core);
    for (const shell of shells) {
      const command = shell.title ?? "bun run dev";
      const id = fake.startBackgroundShell(shell.sessionID, command);
      fake.shells.set(id, {
        status: "running", command, time: { started: Date.now() - 95_000 },
        file: `/tmp/opencode/shell/${id}.log`, output: SHELL_OUTPUT,
      });
    }
  }),
  Storage.getItem(CATALOG_KEY)
    .catch(() => null)
    .then((value) => {
      manyProviders = value === "providers";
      fiveProviders = value === "five";
      extendedCatalog = value === "extended" || value === "ai-gateway" || manyProviders;
      aiGatewayCatalog = value === "ai-gateway";
      longCatalog = value === "long";
    }),
  Storage.getItem(SESSION_ACTIONS_KEY)
    .catch(() => null)
    .then((value) => (sessionActions = value === "true")),
  Storage.getItem(PANE_WIDTH_KEY)
    .catch(() => null)
    .then((value) => (paneWidth = Number(value) || undefined)),
  Storage.getItem(DIFF_KEY)
    .catch(() => null)
    .then((value) => {
      diffFixture = value;
      if (value === "not-git") fixtureTransport(core).git.repo(FOLDERS.aurora).provider = undefined;
      if (value === "busy") {
        // A folder an agent keeps writing in: the branch diff takes 400 ms to answer and every 150 ms
        // the agent creates or removes an empty file (the status changes, the totals don't) and a
        // filesystem.changed arrives.
        const fake = fixtureTransport(core);
        fake.addRoute(async (call, next) => {
          if (call.method !== "GET" || call.path !== "/api/vcs/diff") return undefined;
          await new Promise((resolve) => setTimeout(resolve, 400));
          return next();
        });
        setInterval(() => {
          const repo = fake.git.repo(FOLDERS.aurora);
          const scratch = repo.working.some((file) => file.file === "scratch.txt");
          repo.working = scratch
            ? repo.working.filter((file) => file.file !== "scratch.txt")
            : [...repo.working, { file: "scratch.txt", additions: 0, deletions: 0, patch: "", status: "added" }];
          fake.emit("filesystem.changed", {}, { location: { directory: FOLDERS.aurora } });
        }, 150);
      }
    }),
]);
const ready = signal(false);
void flags
  .then(() => Storage.getItem(ROUTE_KEY))
  .catch(() => null)
  .then((value) => {
    ready.set(true);
    const target = value ?? `session:${fixtureIds.idle}`;
    if (target === "new") navigate({ kind: "new", hostId: "local" }, { replace: true });
    else if (target.startsWith("new:")) navigate({ kind: "new", hostId: "local", draftId: target.slice("new:".length) }, { replace: true });
    else navigate({ kind: "session", hostId: "local", sessionId: target.slice("session:".length) }, { replace: true });
  });

effect(() => {
  void Storage.setItem(SHOWN_ROUTE_KEY, JSON.stringify(route()));
});

mount(() => (
  <HoorseApp core={core}>
    <If when={!ready()}>
      <View />
    </If>
  </HoorseApp>
));
