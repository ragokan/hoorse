import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pending } from "../../runtime/activation";
import { makeClient, ownService } from "../../runtime/own-service";
import { mutations, roots, values } from "cc-proxy/testing/golden";
import type { Probe } from "../probe";

/** One loopback server whose next reply each case sets. */
let reply: () => Response = () => new Response(null, { status: 204 });
let server: ReturnType<typeof Bun.serve> | undefined;
function url() {
  server ??= Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => reply() });
  return `http://127.0.0.1:${server.port}/`;
}
const json = (value: unknown, status = 200, type = "application/json") =>
  new Response(value === undefined ? "" : JSON.stringify(value), {
    status,
    headers: { "content-type": type },
  });

/** Every own field of a thrown error, so a reply's fields copied onto it are recorded too. */
async function failure(run: () => Promise<unknown>) {
  try {
    return { ok: await run() };
  } catch (error) {
    if (!(error instanceof Error)) return { thrown: String(error) };
    return {
      class: error.constructor.name,
      name: error.name,
      message: error.message,
      fields: Object.fromEntries(Object.entries(error)),
    };
  }
}

/** A reply `message` that is not text is copied onto the Error as it is; no server sends one. */
const textMessage = (body: unknown) =>
  !(typeof body === "object" && body !== null && "message" in body) ||
  typeof body.message === "string";
const refusal = { _tag: "Session.NotFoundError", message: "gone", data: { message: "inner" } };
const event = { type: "session.updated", data: { sessionID: "ses_1" }, id: "evt_1", created: 1 };
const registration = { url: "URL", pid: "PID", password: "pw" };
const plugins = {
  data: [
    { id: "other", state: { status: "loaded" } },
    {
      state: { status: "failed" },
      source: { type: "local", path: "/Users/x/coding/opencode-improved" },
    },
  ],
};

export const runtimeProbes: Record<string, Probe> = {
  "native.reject": {
    cases: () => [
      ...[400, 404, 500].flatMap((status) =>
        mutations(`status ${status}`, refusal, 4, status === 400 ? "full" : "none")
          .filter(([, body]) => textMessage(body))
          .map(([label, body]): [string, unknown] => [label, { status, body }]),
      ),
      ...roots.map(([label, body]): [string, unknown] => [label, { status: 400, body }]),
      ["500 unknown", { status: 500, body: { _tag: "UnknownError", message: "x" } }],
      ["404 empty", { status: 404, body: undefined }],
      ["400 text", { status: 400, body: "nope", type: "text/plain" }],
      ["200 problem json", { status: 200, body: { pid: 1 }, type: "application/problem+json" }],
    ],
    run: (input) => {
      const { status, body, type } = input as { status: number; body: unknown; type?: string };
      reply = () => json(body, status, type);
      return failure(() => makeClient({ url: url() }).server.info());
    },
  },
  "native.event": {
    cases: () => [...mutations("event", event, 1, "types"), ...roots, ["not json", "{"]],
    run: async (value) => {
      const data = typeof value === "string" ? value : JSON.stringify(value);
      reply = () =>
        new Response(`data: ${data}\n\n`, { headers: { "content-type": "text/event-stream" } });
      return failure(async () => {
        const events = [];
        for await (const item of makeClient({ url: url() }).event.subscribe({})) events.push(item);
        return events;
      });
    },
  },
  "native.registration": {
    cases: () => [
      ...mutations("registration", registration),
      ...roots,
      ...values(
        "registration",
        registration,
        ["url"],
        [
          "http://127.0.0.1:1/x",
          "http://u:p@127.0.0.1:1/",
          "ftp://127.0.0.1/",
          "http://127.0.0.1:1/?q",
          "not a url",
        ],
      ),
      ...values("registration", registration, ["pid"], [1, 1.5, "1"]),
      ["no password", { url: "URL", pid: "PID" }],
    ],
    run: async (value) => {
      const state = mkdtempSync(join(tmpdir(), "oci-golden-"));
      const previous = process.env.XDG_STATE_HOME;
      process.env.XDG_STATE_HOME = state;
      try {
        if (value !== undefined) {
          const text = JSON.stringify(value)
            .replaceAll('"URL"', JSON.stringify(url()))
            .replaceAll('"PID"', String(process.pid));
          mkdirSync(join(state, "opencode"), { recursive: true });
          writeFileSync(join(state, "opencode/service.json"), text);
        }
        reply = () => json({ pid: process.pid });
        return await failure(async () => {
          await ownService();
          return "client";
        });
      } finally {
        if (previous === undefined) delete process.env.XDG_STATE_HOME;
        else process.env.XDG_STATE_HOME = previous;
        rmSync(state, { recursive: true, force: true });
      }
    },
  },
  "activation.pending": {
    cases: () => [
      ...mutations("plugins", plugins, 5, (path) =>
        /(^|\.)(id|status|type|path)$/.test(path) ? "types" : "none",
      ),
      ...roots,
      ["mine", { data: [{ id: "opencode-improved" }] }],
    ],
    run: (body) => ({
      mine: pending(body, "opencode-improved"),
      other: pending(body, "someone-else"),
    }),
  },
};
