import "@hoorse/protocol/arktype.config";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { precompile } from "@ark/aot/unplugin";
import { type } from "arktype";
import { describe, expect, it } from "bun:test";
import { WSOutboundMessageSchema } from "../../src/messages.js";
import { validateWSOutboundMessage } from "../../src/validation/ws-outbound.js";
import type { OpenCodeEventMessage, OpenCodeCallResponse } from "../../src/opencode/index.js";

const protocolRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

// Precompiled by the test preload, as the protocol's own Types are.
const DefaultInBranch = type.or(
  { type: "'with_default'", enabled: "boolean = true" },
  { type: "'without_default'", label: "string" },
);
const ToolCallItem = type.or(
  { type: "'tool_call'", status: "'running'", callId: "string" },
  { type: "'tool_call'", status: "'completed'", callId: "string", output: "string" },
  { type: "'tool_call'", status: "'failed'", callId: "string", error: "string" },
  { type: "'tool_call'", status: "'canceled'", callId: "string" },
);
const TimelineItem = type.or({ type: "'assistant_message'", text: "string" }, ToolCallItem);
const ToolCallHolder = type({ item: TimelineItem });

describe("WS outbound ArkType validation", () => {
  it("keeps retryable Machine icons additive", () => {
    const frame = {
      type: "session",
      message: { type: "machine.icon.response", payload: { requestId: "request", png: null } },
    };
    const retry = {
      ...frame,
      message: { ...frame.message, payload: { ...frame.message.payload, retryable: true } },
    };
    for (const value of [frame, retry]) {
      expect(validateWSOutboundMessage(value)).toMatchObject({ success: true, data: value });
      expect(WSOutboundMessageSchema(value)).toMatchObject(value);
    }
  });
  it("keeps a remote Mac's resident-memory flag, and a snapshot without it stays valid", () => {
    const snapshot = {
      model: "Mac mini",
      cores: 12,
      uptime: 10,
      cpu: { total: null, user: null, system: null, load: [1, 1, 1] },
      memory: { used: 1, total: 2, wired: 1, compressed: 0 },
      disk: { used: 1, total: 2, free: 1 },
      swap: { used: 0, total: 0 },
      groups: [],
      other: null,
    };
    const frame = (extra: object) => ({
      type: "session",
      message: {
        type: "machine.remote.snapshot.response",
        payload: { requestId: "request", snapshot: { ...snapshot, ...extra }, reason: null },
      },
    });
    for (const value of [frame({}), frame({ residentMemory: true })]) {
      expect(validateWSOutboundMessage(value)).toMatchObject({ success: true, data: value });
    }
  });
  it("keeps a status payload's additional fields", () => {
    const frame = {
      type: "session" as const,
      message: { type: "status" as const, payload: { status: "ready", addedLater: "kept" } },
    };
    expect(validateWSOutboundMessage(frame)).toEqual({ success: true, data: frame });
  });
  it("applies defaults inside discriminated-union branches", () => {
    expect(DefaultInBranch({ type: "with_default" })).toEqual({
      type: "with_default",
      enabled: true,
    });
  });

  it("routes tool-call-like status unions through the current sequential item union", () => {
    for (const item of [
      { type: "tool_call", status: "running", callId: "run" },
      { type: "tool_call", status: "completed", callId: "done", output: "ok" },
      { type: "tool_call", status: "failed", callId: "fail", error: "boom" },
      { type: "tool_call", status: "canceled", callId: "stop" },
    ] as const) {
      expect(ToolCallHolder({ item })).toEqual({ item });
    }
  });

  it("accepts a minimal valid envelope and rejects a corrupted envelope", () => {
    expect(validateWSOutboundMessage({ type: "pong" }).success).toBe(true);
    expect(validateWSOutboundMessage({ type: "not_a_message" }).success).toBe(false);
  });

  it("preserves native background job updates and cancellation responses", () => {
    const messages: (OpenCodeEventMessage | OpenCodeCallResponse)[] = [
      {
        type: "opencode.event",
        payload: {
          subscriptionId: "sub",
          epoch: "epoch",
          events: [
            {
              type: "experimental.job.updated",
              id: "evt_job",
              created: 123,
              location: { directory: "/project" },
              data: {
                info: {
                  kind: "video",
                  id: "job_1",
                  sessionID: "ses_1",
                  status: "cancelled",
                  path: "/project/clip.mp4",
                  time: { started: 100, completed: 123 },
                },
              },
            },
          ],
        },
      },
      {
        type: "opencode.call.response",
        payload: {
          requestId: "cancel",
          status: 204,
          headers: {},
          body: { encoding: "empty" },
          error: null,
        },
      },
    ];
    for (const message of messages) {
      const frame = { type: "session" as const, message };
      expect(validateWSOutboundMessage(frame)).toEqual({ success: true, data: frame });
      expect(WSOutboundMessageSchema(frame)).toEqual(frame);
    }
  });

  // Bundling resolves the `.js` imports, as a packaged consumer does, and fails on a
  // definition the precompiler refuses.
  it("precompiles every validator into small functions", async () => {
    // A single function for the whole protocol made V8's Maglev tier spend ~800 MB and seconds compiling it.
    const outdir = await mkdtemp(join(tmpdir(), "hoorse-ws-outbound-"));
    try {
      const build = await Bun.build({
        entrypoints: [join(protocolRoot, "src/validation/ws-outbound.ts")],
        outdir,
        target: "bun",
        plugins: [precompile.bun()],
      });
      expect(build.logs.map(String)).toEqual([]);
      expect(build.success).toBe(true);
      const bundle = await readFile(join(outdir, "ws-outbound.js"), "utf8");
      // The build writes each compiled unit of a validator behind a comment naming it.
      const units = bundle.split(/^\/\/ arktype:~arktype\//m).slice(1);
      const sizes = units.map((unit) => unit.length);

      expect(sizes.length).toBeGreaterThan(1);
      expect(Math.max(...sizes)).toBeLessThan(1_000_000);
    } finally {
      await rm(outdir, { recursive: true, force: true });
    }
  }, 60_000);

  it("fails every session message type as arktype does", async () => {
    // Shadow mode builds each Type twice, precompiled and with arktype, and throws where their
    // results, errors or members differ.
    const run = Bun.spawn(
      [
        "bun",
        "--no-env-file",
        "--preload",
        "./tests/validation/shadow-preload.ts",
        "./tests/validation/ws-outbound-shadow.ts",
      ],
      { cwd: protocolRoot, stdout: "pipe", stderr: "pipe" },
    );
    const [code, stdout, stderr] = await Promise.all([
      run.exited,
      new Response(run.stdout).text(),
      new Response(run.stderr).text(),
    ]);
    expect(stderr).toBe("");
    expect(code).toBe(0);
    expect(stdout).toContain("checked 44 session message types");
  }, 60_000);

  it("keeps nested union issue paths rooted at the envelope", () => {
    const envelope = {
      type: "session",
      message: {
        type: "get_daemon_config_response",
        payload: { requestId: "config-read", config: { hostnames: 42 } },
      },
    };

    const result = validateWSOutboundMessage(envelope);

    expect(result.success).toBe(false);
    if (result.success) return;
    const paths = result.error.issues.map((issue) => Array.from(issue.path));
    expect(paths.length).toBeGreaterThan(0);
    for (const path of paths) expect(path).toEqual(["message", "payload", "config", "hostnames"]);
  });

  it("applies defaults from the matching session message schema", () => {
    const envelope = {
      type: "session",
      message: {
        type: "directory_suggestions_response",
        payload: { directories: ["/repo"], error: null, requestId: "suggestions" },
      },
    };

    const result = validateWSOutboundMessage(envelope);
    const expected = WSOutboundMessageSchema.assert(envelope);

    expect(result).toEqual({ success: true, data: expected });
    expect(result.success && result.data).toMatchObject({ message: { payload: { entries: [] } } });
  });
});
