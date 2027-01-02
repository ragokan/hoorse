import type { OpenCodeConfig } from "./opencode.js";
import { setTimeout } from "node:timers/promises";

export interface ModelTurn {
  text?: string | string[];
  reasoning?: string | string[];
  delayMs?: number;
  /** Hold response headers while the producer runs to exercise transport cancellation races. */
  responseGate?: Promise<void>;
  /** Serializable response gate for browser fixtures; released by the owning test. */
  gate?: string;
  /**
   * Stops the stream after the delta at `after` until the test releases `gate`. Deltas count from
   * 0: the reasoning chunks, then the text chunks, then one for all tool calls. A case uses it to
   * act while a reply is part-way through, which no `delayMs` can promise on a loaded runner.
   */
  pauses?: ModelPause[];
  inputTokens?: number;
  toolCalls?: ModelToolCall[];
  error?: ModelError;
}

interface ModelPause {
  after: number;
  gate: string;
}

interface ModelError {
  message: string;
  status?: number;
}

interface ModelToolCall {
  name: string;
  args: Record<string, unknown>;
}

export interface FakeModelOptions {
  turns: ModelTurn[];
  scripts?: Record<string, ModelTurn[]>;
  contextWindow?: number;
  /**
   * The last turn of a script answers every later request instead of exhausting it. For a suite
   * whose cases all want the same reply, so none of them counts the prompts the others sent.
   */
  repeatLast?: boolean;
  onRequest?: (request: ModelRequest) => void;
  /**
   * How long a title's answer waits. OpenCode 2.7.0 drops a title when another event of the session is stored in the same
   * moment, and asks again only with the next message, so a case that reads the title needs it after the turn's events.
   */
  titleDelayMs?: number;
}

interface ModelRequest {
  kind: "primary" | "title" | "summary" | "compaction";
  body: unknown;
  model: string;
}

/** What a fake model did, in order: each delta it sent and each gate the test released. */
type FakeModelEvent =
  | { type: "delta"; model: string; turn: number; index: number }
  | { type: "release"; gate: string };

/**
 * The requests a fake model answers before it refuses the rest (until reset()). It keeps every request
 * with its whole conversation, so a loop that keeps prompting it grows the test process without end
 * (13.9 GB in 30 seconds, once); no case sends anywhere near this many.
 */
const REQUEST_LIMIT = 2000;

export function startFakeModel(options: FakeModelOptions) {
  const requests: ModelRequest[] = [];
  const events: FakeModelEvent[] = [];
  const scripts: Record<string, ModelTurn[]> = { scripted: options.turns, ...options.scripts };
  // A pause past the last delta would never hold: the case would race the stream it meant to stop.
  for (const [name, script] of Object.entries(scripts))
    script.forEach((turn, index) => {
      const count = deltaCount(turn);
      for (const pause of turn.pauses ?? [])
        if (pause.after >= count)
          throw new Error(
            `Fake model pause "${pause.gate}" (${name} turn ${index}) comes after delta ${pause.after}, but the turn streams ${count} deltas`,
          );
    });
  // Each pause's latch resolves once a stream has sent the deltas up to it and is held there.
  const reached = new Map(
    Object.values(scripts)
      .flatMap((script) => script.flatMap((turn) => (turn.pauses ?? []).map((pause) => pause.gate)))
      .map((name) => [name, Promise.withResolvers<void>()]),
  );
  const gates = new Map(
    Object.values(scripts)
      .flatMap((script) =>
        script.flatMap((turn) => [
          ...(turn.gate ? [turn.gate] : []),
          ...(turn.pauses ?? []).map((pause) => pause.gate),
        ]),
      )
      .map((name) => [name, Promise.withResolvers<void>()]),
  );
  const cursors = new Map<string, number>();
  const streams = new Set<AbortController>();
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    // A held SSE response must outlive the case, not turn into an unrelated native retry.
    idleTimeout: 0,
    async fetch(request) {
      if (new URL(request.url).pathname !== "/v1/chat/completions")
        return new Response("Unknown endpoint", { status: 404 });
      const body: unknown = await request.json();
      if (requests.length >= REQUEST_LIMIT)
        return Response.json(
          {
            error: {
              message: `Fake model request limit (${REQUEST_LIMIT}) reached: a runaway loop`,
              type: "script_error",
            },
          },
          { status: 400 },
        );
      if (
        typeof body !== "object" ||
        body === null ||
        !("model" in body) ||
        typeof body.model !== "string"
      )
        return new Response("Missing model", { status: 400 });
      let kind: ModelRequest["kind"] = "primary";
      if (body.model === "title" || body.model === "summary" || body.model === "compaction")
        kind = body.model;
      const received = { kind, body, model: body.model };
      requests.push(received);
      options.onRequest?.(received);
      const hidden = {
        title: "Scripted session title",
        summary: "Scripted session summary",
        compaction:
          "## Objective\n- Scripted compaction summary\n\n## Next Move\n- Continue the scripted test.",
      };
      if (kind === "title" && options.titleDelayMs) await setTimeout(options.titleDelayMs);
      const cursor = cursors.get(body.model) ?? 0;
      cursors.set(body.model, cursor + 1);
      const script = scripts[body.model];
      const turn =
        kind === "primary"
          ? script?.[options.repeatLast ? Math.min(cursor, script.length - 1) : cursor]
          : { text: hidden[kind] };
      if (turn === undefined)
        return Response.json(
          { error: { message: "Fake model script exhausted", type: "script_error" } },
          { status: 400 },
        );
      const model = body.model;
      const response = streamTurn({
        turn,
        model,
        sequence: cursor,
        streams,
        signal: request.signal,
        gate: (name) => gates.get(name)!.promise,
        reach: (name) => reached.get(name)!.resolve(),
        sent: (index) => events.push({ type: "delta", model, turn: cursor, index }),
      });
      if (turn.responseGate) await turn.responseGate;
      if (turn.gate) await gates.get(turn.gate)!.promise;
      return response;
    },
  });
  const config: OpenCodeConfig = {
    model: "hoorse-test/scripted",
    providers: {
      "hoorse-test": {
        package: "@opencode/ai/providers/openai-compatible",
        settings: {
          baseURL: `http://127.0.0.1:${server.port}/v1`,
          apiKey: "hoorse-test-no-credential",
        },
        models: {
          ...Object.fromEntries(
            Object.keys(scripts).map((name) => [
              name,
              {
                limit: { context: options.contextWindow ?? 128_000, output: 4096 },
                capabilities: { tools: true, reasoning: { supported: true } },
              },
            ]),
          ),
          title: {},
          summary: {},
          compaction: {},
        },
      },
    },
    agents: {
      title: { model: "hoorse-test/title" },
      summary: { model: "hoorse-test/summary" },
      compaction: { model: "hoorse-test/compaction" },
    },
  };
  return {
    config,
    requests,
    events,
    releaseGate(name: string) {
      const gate = gates.get(name);
      if (!gate) throw new Error(`Unknown fake model gate: ${name}`);
      events.push({ type: "release", gate: name });
      gate.resolve();
    },
    /** Resolves once a stream has reached the pause named `name` and is held there. */
    pauseReached(name: string): Promise<void> {
      const latch = reached.get(name);
      if (!latch) throw new Error(`Unknown fake model pause: ${name}`);
      return latch.promise;
    },
    get activeStreams() {
      return streams.size;
    },
    /**
     * Back to a fresh fake for the next case of a service a file shares: no requests or events,
     * every script at its first turn (the caller refills the script arrays), open streams cut.
     * Gates and pauses are one-shot and stay as they are, so a case that holds a gate or pause
     * is not for a shared fake.
     */
    reset() {
      for (const stream of streams) stream.abort();
      requests.length = 0;
      events.length = 0;
      cursors.clear();
    },
    url: `http://127.0.0.1:${server.port}/v1`,
    async stop() {
      for (const stream of streams) stream.abort();
      for (const gate of gates.values()) gate.resolve();
      await server.stop(true);
    },
    [Symbol.asyncDispose]() {
      return this.stop();
    },
  };
}

/** Waits for `promise`, or rejects once the stream is cancelled. */
function untilAborted(promise: Promise<void>, signal: AbortSignal) {
  signal.throwIfAborted();
  const aborted = Promise.withResolvers<never>();
  const abort = () => aborted.reject(signal.reason);
  signal.addEventListener("abort", abort, { once: true });
  return Promise.race([promise, aborted.promise]).finally(() =>
    signal.removeEventListener("abort", abort),
  );
}

function chunks(text: string | string[] | undefined): string[] {
  if (text === undefined) return [];
  return typeof text === "string" ? [text] : text;
}

/** The deltas `streamTurn` sends for `turn`, which its pauses index. */
function deltaCount(turn: ModelTurn): number {
  if (turn.error) return 0;
  return chunks(turn.reasoning).length + chunks(turn.text).length + (turn.toolCalls ? 1 : 0);
}

interface StreamTurnOptions {
  turn: ModelTurn;
  model: string;
  sequence: number;
  streams: Set<AbortController>;
  signal: AbortSignal;
  gate: (name: string) => Promise<void>;
  reach: (name: string) => void;
  sent: (index: number) => void;
}

function streamTurn({
  turn,
  model,
  sequence,
  streams,
  signal: requestSignal,
  gate,
  reach,
  sent,
}: StreamTurnOptions): Response {
  if (turn.error)
    return Response.json(
      {
        error: { message: turn.error.message, type: "scripted_error", code: "scripted_error" },
      },
      { status: turn.error.status ?? 400 },
    );
  const toolCalls = turn.toolCalls?.map((call, index) => ({
    index,
    id: `scripted_${sequence}_${index}`,
    type: "function",
    function: { name: call.name, arguments: JSON.stringify(call.args) },
  }));
  const chunk = {
    id: "scripted",
    object: "chat.completion.chunk",
    created: 0,
    model: model,
    choices: [{ index: 0, delta: {}, finish_reason: null }],
  };
  const reason = toolCalls?.length ? "tool_calls" : "stop";
  const finish = {
    ...chunk,
    choices: [{ index: 0, delta: {}, finish_reason: reason }],
    usage: {
      prompt_tokens: turn.inputTokens ?? 16,
      completion_tokens: 4,
      total_tokens: (turn.inputTokens ?? 16) + 4,
    },
  };
  const deltas: Record<string, unknown>[] = [];
  for (const text of chunks(turn.reasoning)) deltas.push({ reasoning_content: text });
  for (const text of chunks(turn.text)) deltas.push({ content: text });
  if (toolCalls) deltas.push({ tool_calls: toolCalls });
  const encoder = new TextEncoder();
  const abort = new AbortController();
  // A disconnect can precede Bun taking ownership of the body, when body.cancel cannot run.
  const signal = AbortSignal.any([abort.signal, requestSignal]);
  streams.add(abort);
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        for (const [index, delta] of deltas.entries()) {
          controller.enqueue(
            encoder.encode(
              `data: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`,
            ),
          );
          sent(index);
          const pauses = (turn.pauses ?? []).filter((pause) => pause.after === index);
          for (const pause of pauses) {
            reach(pause.gate);
            await untilAborted(gate(pause.gate), signal);
          }
          // A pause stands in for the delay: the next delta goes as soon as the gate opens. A stream
          // that reported its pause without holding there would send it before the test released.
          if (!pauses.length) await setTimeout(turn.delayMs ?? 0, undefined, { signal });
        }
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(finish)}\n\ndata: [DONE]\n\n`));
        controller.close();
      } catch (error) {
        if (!signal.aborted) controller.error(error);
      } finally {
        streams.delete(abort);
      }
    },
    cancel() {
      abort.abort();
    },
  });
  return new Response(stream, { headers: { "Content-Type": "text/event-stream" } });
}
