import { Plugin } from "@opencode/plugin";
import type { Schema } from "effect";
import { createClaudeAutoResumeRpc, registerClaudeAutoResume } from "../../../auto-resume";
import { NativeTransportError, ownService } from "../../../../../runtime/own-service";
import { isRecord } from "../../../../../shared/record";

interface Call {
  sessionID?: string;
  event?: { type: string; created: number };
  started: number;
  finished?: number;
  rejected?: boolean;
}
function isPayload(value: unknown): value is Pick<Call, "sessionID" | "event"> {
  return (
    isRecord(value) &&
    (value.sessionID === undefined || typeof value.sessionID === "string") &&
    (value.event === undefined ||
      (isRecord(value.event) &&
        typeof value.event.type === "string" &&
        typeof value.event.created === "number"))
  );
}
interface State {
  sessionID?: string;
  fault?: "read";
  failures: number;
  connections: number[];
  calls: Call[];
  current?: Call;
  patched: WeakSet<object>;
  scan?: { values: Map<string, Schema.Json>; visited: string[] };
}
const sharedKey = Symbol.for("opencode-improved.test.transient-pool-recovery");
const globals = globalThis as typeof globalThis & { [sharedKey]?: State };
const state = (globals[sharedKey] ??= {
  failures: 0,
  connections: [],
  calls: [],
  patched: new WeakSet(),
});
const prefix = "claude/auto-resume/";

export default Plugin.define({
  id: "opencode-improved",
  async setup(ctx) {
    const client = await ownService();
    if (!state.patched.has(client)) {
      state.patched.add(client);
      const call = client.rpc.call.bind(client.rpc);
      client.rpc.call = async (input, options) => {
        if (input.method !== "claude.auto_resume.reconcile") return call(input, options);
        const payload = input.input;
        if (!isPayload(payload)) throw new Error("Invalid reconciliation input");
        const entry: Call = { ...payload, started: Date.now() };
        state.calls.push(entry);
        state.current = entry;
        try {
          return await call(input, options);
        } catch (error) {
          entry.rejected = true;
          throw error;
        } finally {
          entry.finished = Date.now();
          state.current = undefined;
        }
      };
      const subscribe = client.event.subscribe.bind(client.event);
      client.event.subscribe = async function* (options) {
        // This is the production owner, not a second observer or a test reconnect.
        if (options.types?.includes("config.updated")) state.connections.push(Date.now());
        yield* subscribe(options);
      };
      const fail = (fault: State["fault"]) => {
        if (
          state.fault === fault &&
          state.failures === 0 &&
          state.current?.sessionID === state.sessionID &&
          state.current?.event?.type === "session.execution.succeeded"
        ) {
          state.failures++;
          throw new NativeTransportError("Private one-time final-event transport failure");
        }
      };
      const get = client.experimental.automation.get;
      client.experimental.automation.get = async (input, options) => {
        fail("read");
        return get(input, options);
      };
    }
    const recovery = createClaudeAutoResumeRpc(ctx);
    const scanContext: Plugin.Context = {
      ...ctx,
      storage: {
        ...ctx.storage,
        async get(key: string) {
          const id = key.slice(prefix.length);
          if (key.startsWith(prefix)) {
            state.scan!.visited.push(id);
            if (id === "a-unexpected") throw new NativeTransportError("Private scan failure");
            if (id === "b-disabled")
              throw Object.assign(
                new Error(
                  "Automations are disabled. Set automations to true in config to enable them.",
                ),
                {
                  _tag: "ForbiddenError",
                },
              );
          }
          return state.scan!.values.get(key);
        },
        async set(key, value) {
          state.scan!.values.set(key, structuredClone(value));
        },
        async remove(key: string) {
          state.scan!.values.delete(key);
        },
        async scan() {
          return {
            entries: [...state.scan!.values]
              .filter(([key]) => key.startsWith(prefix))
              .map(([key, value]) => ({ key, value })),
          };
        },
      },
    };
    await ctx.rpc.register(
      {
        id: "opencode-improved",
        events: {},
        methods: {
          ...recovery.methods,
          "fixture.transient.seed": { input: { type: "object" }, output: {} },
          "fixture.transient.probe": { input: { type: "object" }, output: {} },
          "fixture.transient.scan_prepare": { input: { type: "object" }, output: {} },
          "fixture.transient.scan": { input: { type: "object" }, output: {} },
        },
      },
      {
        ...recovery.handlers,
        async "fixture.transient.seed"(input: unknown) {
          if (
            !isRecord(input) ||
            typeof input.sessionID !== "string" ||
            typeof input.scheduleID !== "string" ||
            (input.fault !== undefined && input.fault !== "read")
          )
            throw new Error("Invalid transient recovery seed");
          const { sessionID, scheduleID, fault } = input;
          const child = await client.session.get({ sessionID });
          const history = await client.session.context({ sessionID });
          const user = history.findLast((message) => message.type === "user");
          if (!user || child.time.busy === undefined)
            throw new Error("Seed needs an admitted turn");
          state.sessionID = sessionID;
          state.fault = fault;
          await ctx.storage.set(prefix + sessionID, {
            scheduleID,
            inputID: user.id,
            busyAt: child.time.busy,
          });
          // Only refusal classification/admission is seeded. The native wake, prompt
          // hook, final success SSE, reconciliation and subscription retry are real.
          await recovery.onRegistered();
          return {};
        },
        async "fixture.transient.probe"() {
          return JSON.parse(
            JSON.stringify({
              failures: state.failures,
              connections: [...state.connections],
              calls: state.calls.map((call) => ({ ...call })),
              pointer: state.sessionID
                ? ((await ctx.storage.get(prefix + state.sessionID)) ?? null)
                : null,
              scan: state.scan
                ? { keys: [...state.scan.values.keys()], visited: [...state.scan.visited] }
                : null,
            }),
          );
        },
        async "fixture.transient.scan_prepare"(input: unknown) {
          const forbiddenOnly = isRecord(input) && input.forbiddenOnly === true;
          const ids = [...(!forbiddenOnly ? ["a-unexpected"] : []), "b-disabled", "c-healthy"];
          state.scan = {
            values: new Map(
              ids.map((id) => [
                prefix + id,
                { scheduleID: "", inputID: id, busyAt: 1, released: true },
              ]),
            ),
            visited: [],
          };
          return {};
        },
        async "fixture.transient.scan"() {
          return createClaudeAutoResumeRpc(scanContext).handlers["claude.auto_resume.reconcile"](
            {},
          );
        },
      },
    );
    await registerClaudeAutoResume(ctx);
    await recovery.onRegistered();
  },
});
