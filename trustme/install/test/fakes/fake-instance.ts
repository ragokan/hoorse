// Fake Trustme OpenCode instance for checks tests. Serves the routes trustme/install/checks.ts reads,
// records prompts in FAKE_STATE_FILE, writes its registration file and a ready marker.
//   bun fake-instance.ts --port N --registration FILE --ready FILE [--home DIR] [--version V]
//        [--plugins ocPlugin,trustmePlugin] [--turn-reply TEXT] [--turn-outcome succeeded]
//        [--assistant-provider claude-agent] [--claude-models claude-haiku-5-5] [--cold-reads N]
// --cold-reads N: the home folder is still loading for its first N plugin reads, which then list no plugins
// while the model list is empty, as OpenCode answers before a folder's Location has loaded.
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { TESTED_OPENCODE_VERSION } from "../../../../packages/oc-plugin/src/opencode-version";

const flag = (name: string, fallback: string): string => {
  const at = process.argv.indexOf("--" + name);
  return at >= 0 ? (process.argv[at + 1] ?? fallback) : fallback;
};
const port = Number(flag("port", "0"));
const registration = flag("registration", "");
const ready = flag("ready", "");
const home = flag("home", "/tmp/fake-trustme-home");
const version = flag("version", TESTED_OPENCODE_VERSION);
const [ocPlugin, trustmePlugin] = flag(
  "plugins",
  "/live/oc-plugin,/checkout/trustme/opencode-plugin",
).split(",");
const reply = flag("turn-reply", "TRUSTME-OK");
const outcome = flag("turn-outcome", "succeeded");
const provider = flag("assistant-provider", "claude-agent");
const models = flag("claude-models", "claude-haiku-5-5").split(",");
const password = flag("password", "instance-password");
const coldReads = Number(flag("cold-reads", "0"));
const stateFile = process.env.FAKE_STATE_FILE ?? "";
const state = {
  prompts: [] as unknown[],
  modelsSwitched: [] as unknown[],
  deletes: 0,
  pluginQueries: 0,
};
const save = () => {
  if (stateFile) writeFileSync(stateFile, JSON.stringify(state));
};

const json = (value: unknown, status = 200): Response => Response.json(value, { status });
const auth = (request: Request): boolean =>
  request.headers.get("authorization") ===
  "Basic " + Buffer.from("opencode:" + password).toString("base64");

const pluginsReply = (location: string | null) => ({
  location: { directory: location },
  data: [
    { id: "opencode.builtin", state: { status: "active" }, source: { type: "builtin" } },
    {
      id: "opencode-improved",
      state: { status: "active" },
      source: { type: "local", path: ocPlugin },
    },
    ...(trustmePlugin === "none"
      ? []
      : [
          {
            id: "trustme",
            state: { status: "active" },
            source: { type: "local", path: trustmePlugin },
          },
        ]),
  ],
});
const modelsReply = (location: string | null) => ({
  location: { directory: location },
  data: [
    ...models.map((id) => ({
      id,
      modelID: id,
      providerID: "claude-agent",
      status: "active",
      enabled: true,
    })),
    {
      id: "other-model",
      modelID: "other-model",
      providerID: "openai",
      status: "active",
      enabled: true,
    },
  ],
});
const contextReply = () => ({
  data: [
    { id: "msg_user", type: "user", text: "Acceptance check" },
    {
      id: "msg_assistant",
      type: "assistant",
      model: { id: models[0], providerID: provider },
      content: [{ type: "text", text: reply }],
    },
  ],
});

async function sessionRoute(
  request: Request,
  sessionID: string,
  tail: string,
): Promise<Response | undefined> {
  if (tail === "/model" && request.method === "POST") {
    state.modelsSwitched.push(await request.json());
    save();
    return new Response(null, { status: 204 });
  }
  if (tail === "/prompt" && request.method === "POST") {
    state.prompts.push(await request.json());
    save();
    return json({ data: { id: "inbox_fake" } });
  }
  if (tail === "/context" && request.method === "GET") {
    return json(state.prompts.length ? contextReply() : { data: [] });
  }
  if (tail === "" && request.method === "DELETE") {
    state.deletes += 1;
    save();
    return new Response(null, { status: 204 });
  }
  if (tail === "" && request.method === "GET") {
    return json({ data: { id: sessionID, outcome, time: { idle: Date.now() } } });
  }
  return undefined;
}

const server = Bun.serve({
  hostname: "127.0.0.1",
  port,
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (!auth(request)) return json({ error: "unauthorized" }, 401);
    if (url.pathname === "/api/info")
      return json({ version, pid: process.pid, hostname: "fake", urls: [server.url.origin] });
    if (url.pathname === "/api/plugin") {
      state.pluginQueries += 1;
      save();
      const location = url.searchParams.get("location[directory]");
      return json(
        location === home && state.pluginQueries > coldReads
          ? pluginsReply(location)
          : { location: { directory: location }, data: [] },
      );
    }
    if (url.pathname === "/api/model") {
      const location = url.searchParams.get("location[directory]");
      if (state.pluginQueries <= coldReads)
        return json({ location: { directory: location }, data: [] });
      return json(modelsReply(location));
    }
    if (url.pathname === "/api/session" && request.method === "POST")
      return json({ data: { id: "ses_fake_accept" } });
    if (
      /^\/api\/experimental\/session\/[^/]+\/wait$/.test(url.pathname) &&
      request.method === "POST"
    ) {
      return new Response(null, { status: 204 });
    }
    const session = /^\/api\/session\/([^/]+)(\/.*)?$/.exec(url.pathname);
    if (session) {
      const response = await sessionRoute(request, session[1] ?? "", session[2] ?? "");
      if (response) return response;
    }
    return json({ error: "not found", path: url.pathname }, 404);
  },
});

if (registration) {
  mkdirSync(dirname(registration), { recursive: true });
  writeFileSync(
    registration,
    JSON.stringify({
      id: "fake-instance",
      version,
      url: server.url.origin,
      pid: process.pid,
      password,
    }),
    { mode: 0o600 },
  );
  chmodSync(registration, 0o600);
}
if (ready) writeFileSync(ready, String(process.pid));
process.on("SIGTERM", () => {
  // The process exits on the next line: there is nothing to wait for.
  void server.stop(true);
  process.exit(0);
});
