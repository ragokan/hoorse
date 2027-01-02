/**
 * The real Claude Code binary on a remote pool client, end to end: OpenCode's claude-agent provider
 * runs it through the plugin's launcher and `cc-proxy run`, its requests pass the plugin's relay,
 * and a fake pool host plays Anthropic. No account or login is involved: Claude gets cc-proxy's
 * placeholder token and talks only to loopback.
 *
 * Opt-in, as CI keeps every real provider CLI off its PATH: set OI_REAL_CLAUDE to the Claude binary
 * (the one cc-proxy's claudePath names on the host), and OI_CC_PROXY_SOURCE to a cc-proxy checkout
 * with the relay hook when the pinned dependency predates it.
 */
import { expect, test } from "bun:test";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { shellQuote } from "../shared/shell-quote";
import { startOpenCode } from "../../test-utils/opencode";
import { installTestOpenCode, testOpenCodeVersion } from "../../test-utils/opencode-binary";
import { TRIM_ABOVE } from "./budget";

const claudePath = process.env.OI_REAL_CLAUDE;
const ccProxySource =
  process.env.OI_CC_PROXY_SOURCE ?? join(import.meta.dir, "../../node_modules/cc-proxy");
const SHOTS = Number(process.env.OI_REAL_CLAUDE_SHOTS ?? 64);
const TURN_MS = Number(process.env.OI_REAL_CLAUDE_TURN_MS ?? 600_000);
const KEY = "fixture-pool-key";
/** What the config template sets as OpenCode's image limits (`media.image`). */
const MAX_EDGE = 1568;

interface Block {
  type: string;
  name?: string;
  source?: { type: string; media_type?: string; data?: string; content?: Block[] | string };
  content?: Block[] | string;
  text?: string;
}
interface Sent {
  bytes: number;
  main: boolean;
  /** claude-agent started Claude over with OpenCode's history instead of resuming it. */
  checkpoint: boolean;
  shots: number;
  images: { mime: string; width: number; characters: number }[];
  notes: number;
}

function width(bytes: Buffer, mime: string) {
  if (mime === "image/png") return bytes.readUInt32BE(16);
  for (let at = 2; at + 9 < bytes.length;) {
    if (bytes[at] !== 0xff) return -1;
    const marker = bytes[at + 1];
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
      return bytes.readUInt16BE(at + 7);
    at += 2 + bytes.readUInt16BE(at + 2);
  }
  return -1;
}

function inspect(
  body: { messages?: { role: string; content: Block[] | string }[]; tools?: { name: string }[] },
  raw: string,
): Sent {
  const images: Sent["images"] = [];
  let notes = 0;
  let shots = 0;
  const visit = (blocks: Block[] | string | undefined) => {
    if (!Array.isArray(blocks)) return;
    for (const block of blocks) {
      if (block.type === "image" && block.source?.type === "base64") {
        const data = Buffer.from(block.source.data!, "base64");
        images.push({
          mime: block.source.media_type!,
          width: width(data, block.source.media_type!),
          characters: block.source.data!.length,
        });
      }
      // A checkpoint carries tool images as documents of content.
      if (block.type === "document" && block.source?.type === "content")
        visit(block.source.content);
      if (block.type === "text" && block.text?.includes("removed to keep the request small"))
        notes++;
      if (block.type === "tool_use" && block.name === "mcp__opencode__shot") shots++;
      if (block.type === "tool_result") visit(block.content);
    }
  };
  for (const message of body.messages ?? []) visit(message.content);
  return {
    bytes: Buffer.byteLength(raw),
    main: !!body.tools?.some((tool) => tool.name === "mcp__opencode__shot"),
    checkpoint: raw.includes("<conversation-checkpoint>"),
    shots,
    images,
    notes,
  };
}

function sse(events: [string, unknown][]) {
  return events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

/** cc-proxy's pool host as Claude and `cc-proxy run` see it, answering as Anthropic would. */
function poolHost(o: { shots: number; holdAt?: number }) {
  const sent: Sent[] = [];
  const unauthorized: string[] = [];
  let issued = 0;
  const held = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const encoder = new TextEncoder();
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    maxRequestBodySize: 512 * 1024 * 1024,
    async fetch(request) {
      const url = new URL(request.url);
      if (request.headers.get("x-cc-remote-key") !== KEY) {
        unauthorized.push(url.pathname);
        return Response.json(
          {
            type: "error",
            error: { type: "authentication_error", message: "cc-proxy: remote key required" },
          },
          { status: 401 },
        );
      }
      if (url.pathname === "/cc/v1/status")
        return Response.json({
          at: new Date().toISOString(),
          spentUntil: null,
          accounts: [
            { id: "a", label: "pool", enabled: true, eligible: true, state: "ok", windows: [] },
          ],
        });
      if (url.pathname === "/v1/messages/count_tokens")
        return Response.json({ input_tokens: 1000 });
      if (url.pathname !== "/v1/messages")
        return Response.json(
          { type: "error", error: { type: "not_found_error", message: "fixture" } },
          { status: 404 },
        );
      const raw = await request.text();
      const body = JSON.parse(raw);
      const request_ = inspect(body, raw);
      sent.push(request_);
      const message = {
        id: `msg_${sent.length}`,
        type: "message",
        role: "assistant",
        model: body.model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: {
          input_tokens: 100,
          output_tokens: 1,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
        },
      };
      // Counted here, so a Claude started over cannot loop.
      const hold = request_.main && issued === o.holdAt;
      const tool = request_.main && issued < o.shots;
      if (tool) issued++;
      const block = tool
        ? {
            type: "tool_use",
            id: `toolu_${issued}`,
            name: "mcp__opencode__shot",
            input: {},
          }
        : { type: "text", text: "" };
      const delta = tool
        ? {
            type: "input_json_delta",
            partial_json: JSON.stringify({ width: 1800, height: 1000, photo: true }),
          }
        : { type: "text_delta", text: request_.main ? "done" : "Screenshots" };
      if (!body.stream)
        return Response.json({
          ...message,
          content: [
            tool
              ? { ...block, input: { width: 1800, height: 1000, photo: true } }
              : { type: "text", text: delta.text },
          ],
          stop_reason: tool ? "tool_use" : "end_turn",
        });
      const [opening, ...rest] = sse([
        ["message_start", { type: "message_start", message }],
        ["content_block_start", { type: "content_block_start", index: 0, content_block: block }],
        ["content_block_delta", { type: "content_block_delta", index: 0, delta }],
        ["content_block_stop", { type: "content_block_stop", index: 0 }],
        [
          "message_delta",
          {
            type: "message_delta",
            delta: { stop_reason: tool ? "tool_use" : "end_turn", stop_sequence: null },
            usage: { output_tokens: 5 },
          },
        ],
        ["message_stop", { type: "message_stop" }],
      ]);
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          controller.enqueue(encoder.encode(opening));
          if (hold) {
            held.resolve();
            await release.promise;
          }
          for (const event of rest) controller.enqueue(encoder.encode(event));
          controller.close();
        },
      });
      return new Response(stream, {
        headers: { "content-type": "text/event-stream", "request-id": `req_${sent.length}` },
      });
    },
  });
  return {
    url: server.url.origin,
    sent,
    unauthorized,
    held: held.promise,
    release: () => release.resolve(),
    stop: () => server.stop(true),
  };
}

async function launch(poolUrl: string) {
  const root = await mkdtemp(join(tmpdir(), "oi-real-claude-"));
  const ccProxy = join(root, "cc-proxy");
  await writeFile(
    ccProxy,
    `#!/usr/bin/env bash\nexec ${shellQuote(process.execPath)} ${shellQuote(join(ccProxySource, "cli/main.ts"))} "$@"\n`,
    { mode: 0o700 },
  );
  const binary =
    process.env.HOORSE_TEST_OPENCODE_BIN ??
    (await installTestOpenCode({ version: testOpenCodeVersion() })).binary;
  const wrapper = join(root, "opencode");
  // Claude Code stays on loopback: no update checks, telemetry or other traffic.
  await writeFile(
    wrapper,
    [
      "#!/usr/bin/env bash",
      "export CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 DISABLE_AUTOUPDATER=1 CLAUDE_CODE_MAX_RETRIES=1",
      `exec ${shellQuote(binary)} "$@"`,
      "",
    ].join("\n"),
    { mode: 0o700 },
  );
  const service = await startOpenCode({
    binary: wrapper,
    config: { media: { image: { max_width: MAX_EDGE, max_height: MAX_EDGE } } },
    plugins: [
      {
        package: join(import.meta.dir, "fixtures/remote-claude"),
        options: { poolUrl, claudePath: claudePath!, ccProxyPath: ccProxy },
      },
      { package: join(import.meta.dir, "fixtures/image-tool") },
    ],
  });
  const auth = `Basic ${Buffer.from(`opencode:${service.password}`).toString("base64")}`;
  async function call(path: string, body?: unknown, timeout = 30_000) {
    const response = await fetch(service.url + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { authorization: auth, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
    });
    if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
    return response.status === 204 ? null : response.json();
  }
  const query = `?location[directory]=${encodeURIComponent(service.directory)}`;
  await call(`/api/integration${query}`);
  let model: string | undefined;
  for (const end = Date.now() + 60_000; !model && Date.now() < end; await Bun.sleep(200)) {
    const listed = JSON.stringify(await call(`/api/model${query}`));
    model = ["sonnet", "default", "opus"].find(
      (id) => listed.includes(`"providerID":"claude-agent"`) && listed.includes(`"id":"${id}"`),
    );
  }
  async function diagnose(error: unknown, pool?: { sent: Sent[]; unauthorized: string[] }) {
    const files = await readdir(service.root, { recursive: true });
    const logs = files.filter((file) => file.endsWith(".log"));
    const text: string[] = [];
    for (const file of logs) {
      const lines = (await Bun.file(join(service.root, file)).text()).split("\n");
      text.push(
        `== ${file}\n${lines
          .filter((line) => !line.includes("level=DEBUG"))
          .join("\n")
          .slice(-20_000)}`,
      );
    }
    const report = [
      `error: ${error instanceof Error ? error.stack : String(error)}`,
      `requests: ${JSON.stringify(pool ? summary(pool.sent) : null)}`,
      `unauthorized: ${JSON.stringify(pool?.unauthorized)}`,
      `files: ${files.filter((file) => file.includes("cc-proxy") || file.includes("oc-cc")).join(", ")}`,
      ...text,
    ].join("\n");
    await Bun.write(
      process.env.OI_REAL_CLAUDE_DIAG ?? join(tmpdir(), "oi-real-claude-diag.txt"),
      report,
    );
  }
  if (!model) {
    const error = new Error("claude-agent listed no model");
    await diagnose(error);
    throw error;
  }
  const step = (name: string) => console.error(`[real-claude] ${new Date().toISOString()} ${name}`);
  return {
    service,
    call,
    diagnose,
    async session() {
      const result: { data: { id: string } } = await call("/api/session", {
        location: { directory: service.directory },
        model: { providerID: "claude-agent", id: model },
      });
      return result.data.id;
    },
    async turn(session: string, text: string) {
      step("prompt");
      await call(`/api/session/${session}/prompt`, { text });
      step("wait");
      await call(`/api/experimental/session/${session}/wait`, {}, TURN_MS);
      step("settled");
    },
    async cleanup() {
      try {
        await service.stop();
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
  };
}

const MB = 1024 * 1024;
const summary = (sent: Sent[]) =>
  sent
    .filter((request) => request.main)
    .map((request) => ({
      checkpoint: request.checkpoint,
      shots: request.shots,
      bytes: request.bytes,
      images: request.images.length,
      imageCharacters: request.images.reduce((total, image) => total + image.characters, 0),
      widths: [...new Set(request.images.map((image) => `${image.mime}:${image.width}`))],
      notes: request.notes,
    }));

test.skipIf(!claudePath)(
  "a real Claude turn of 60+ screenshots reaches the pool host downscaled and within the budget, through the relay",
  async () => {
    const pool = poolHost({ shots: SHOTS });
    const harness = await launch(pool.url);
    try {
      const session = await harness.session();
      await harness.turn(session, "Take the screenshots.").catch(async (error) => {
        await harness.diagnose(error, pool);
        throw error;
      });
      const requests = summary(pool.sent);
      await Bun.write(
        process.env.OI_REAL_CLAUDE_REPORT ?? join(tmpdir(), "oi-real-claude.json"),
        JSON.stringify(requests, null, 1),
      );
      expect(pool.unauthorized).toEqual([]);
      // One Claude process ran the whole turn, resumed step after step.
      expect(requests.filter((request) => request.checkpoint)).toEqual([]);
      expect(requests.at(-1)!.shots).toBe(SHOTS);
      // OpenCode resized the 1800 px originals before Claude saw them, so the relay only cuts.
      const widths = new Set(requests.flatMap((request) => request.widths));
      expect([...widths]).toEqual([`image/jpeg:${MAX_EDGE}`]);
      for (const request of requests)
        expect(request.imageCharacters).toBeLessThanOrEqual(TRIM_ABOVE);
      expect(requests.at(-1)!.notes).toBeGreaterThan(0);
      expect(Math.max(...requests.map((request) => request.bytes))).toBeLessThan(
        TRIM_ABOVE + 2 * MB,
      );
    } finally {
      await harness.cleanup();
      await pool.stop();
    }
  },
  900_000,
);

test.skipIf(!claudePath)(
  "a relay that stops mid-turn fails that turn, and the next one reaches the pool host directly",
  async () => {
    const pool = poolHost({ shots: 3, holdAt: 2 });
    const harness = await launch(pool.url);
    try {
      const session = await harness.session();
      const turn = harness.turn(session, "Take the screenshots.");
      await pool.held;
      await harness.service.client.rpc.call({
        rpcID: "opencode-improved",
        method: "fixture.relay.stop",
        input: {},
        location: { directory: harness.service.directory },
      });
      pool.release();
      await turn;
      const outcome = async () => {
        const context = await harness.service.client.session.context({
          sessionID: session,
        });
        return context.findLast((entry) => entry.type === "idle");
      };
      // What the user sees: Claude's own connection error ends the turn.
      const failed = await outcome();
      const before = pool.sent.length;
      // The next launch finds no relay behind the published address and goes to the pool host.
      await harness.turn(session, "Take the screenshots again.");
      const next = await outcome();
      await Bun.write(
        process.env.OI_REAL_CLAUDE_DEATH ?? join(tmpdir(), "oi-real-claude-death.json"),
        JSON.stringify({ failed, next, sentAfter: pool.sent.length - before }, null, 1),
      );
      expect(failed).toMatchObject({
        outcome: "failed",
        error: { message: expect.stringContaining("ECONNREFUSED") },
      });
      expect(next).toMatchObject({ outcome: "succeeded" });
      expect(pool.sent.length).toBeGreaterThan(before);
    } finally {
      await harness.cleanup();
      await pool.stop();
    }
  },
  900_000,
);
