import { Plugin } from "@opencode/plugin";
import { setup } from "../../../../index";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import {
  hasPendingPoolAdmission,
  hasPoolRecovery,
  registerClaudeAutoResume,
} from "../../auto-resume";
import { NativeTransportError, ownService } from "../../../../runtime/own-service";
import { setAuthFeedbackTarget } from "../../auth-feedback";
import { activeWork } from "../../../../delegation/active-work";
import { observeDescendants } from "../../../../delegation/settlement";
import { sweep } from "../../../../delegation/cleanup";
import { ArchiveError } from "../../../../delegation/archive-error";
import { archive } from "../../../../delegation/archive-tree";
import { locked } from "../../../../runtime/locks";
import { edges } from "../../../../delegation/state";
import { runtime } from "../../../../delegation/runtime";
import { POOL_HOLD_NAME } from "../../../../delegation/pool-hold";
import { recordOrEmpty, string } from "../../../../delegation/values";
import { Effect, Fiber } from "effect";

function safeKeys(read: () => object) {
  try {
    return Object.keys(read());
  } catch {
    return null;
  }
}

export default Plugin.define({
  id: "opencode-improved",
  async setup(ctx) {
    // Stands in for a slow plugin setup that OpenCode's startup model probe can outrun.
    if (process.env.S1_SETUP_DELAY_MS) await Bun.sleep(Number(process.env.S1_SETUP_DELAY_MS));
    const fault = process.env.S1_RECOVERY_FAULT;
    if (fault) {
      const client = await ownService();
      const automation = { ...ctx.experimental.automation };
      ctx = { ...ctx, experimental: { ...ctx.experimental, automation } };
      if (fault === "never-create") {
        automation.create = async () => {
          appendFileSync(process.env.S1_LOG! + ".uncommitted", "{}\n");
          throw new NativeTransportError("Private create never committed");
        };
      }
      if (fault === "permission-create") {
        automation.create = async () => {
          appendFileSync(process.env.S1_LOG! + ".permission-create", "{}\n");
          throw {
            _tag: "Permission.BlockedError",
            message: "Fixture automation permission denial",
          };
        };
      }
      if (fault === "retire-row") {
        const remove = automation.delete;
        const call = client.rpc.call.bind(client.rpc);
        const marker = process.env.S1_LOG! + ".retired";
        const restarted = existsSync(marker);
        // The pool hold creates and deletes its own wake through this context too. It is not the
        // retirement under test and must not spend the fault; its ids outlive a restart in a file.
        const wakes = process.env.S1_LOG! + ".pool-hold-wakes";
        const wake = (id: string) => existsSync(wakes) && readFileSync(wakes, "utf8").includes(id);
        const create = automation.create;
        automation.create = async (input) => {
          const row = await create(input);
          if (input.name === POOL_HOLD_NAME) appendFileSync(wakes, row.id + "\n");
          return row;
        };
        client.rpc.call = async (input, options) => {
          if (!restarted && existsSync(marker) && input.method === "claude.auto_resume.reconcile")
            return { output: {} };
          return call(input, options);
        };
        automation.delete = async (input) => {
          await remove(input);
          if (!wake(input.automationID) && !existsSync(marker)) {
            writeFileSync(marker, "{}\n");
            throw new NativeTransportError("Private retirement acknowledgement loss");
          }
        };
      }
      if (fault === "pointer-write") {
        const set = ctx.storage.set;
        let failed = false;
        ctx = {
          ...ctx,
          storage: {
            ...ctx.storage,
            async set(key, value) {
              if (
                !failed &&
                key.startsWith("claude/auto-resume/") &&
                typeof value === "object" &&
                value !== null &&
                "scheduleID" in value &&
                value.scheduleID
              ) {
                failed = true;
                throw new Error("Private pointer write fault");
              }
              await set(key, value);
            },
          },
        };
      }
      if (fault === "ambiguous-create") {
        const create = automation.create;
        const list = automation.list;
        let failed = false;
        let hidden = 0;
        automation.create = async (input) => {
          if (!failed) {
            failed = true;
            hidden = 2;
            await create(input);
            throw new NativeTransportError("Private lost create response");
          }
          return create(input);
        };
        automation.list = async (input) => (hidden-- > 0 ? [] : list(input));
      }
      if (fault === "late-create") {
        const create = automation.create;
        const call = client.rpc.call.bind(client.rpc);
        const dispatched = process.env.S1_LOG! + ".late-create.json";
        // Hold asynchronous reconciliation so the late row deterministically reaches
        // prompt preparation; otherwise a queued manual-turn event may delete it first.
        client.rpc.call = async (input, options) => {
          if (
            input.method === "claude.auto_resume.reconcile" &&
            !existsSync(process.env.S1_LOG! + ".release-reconcile")
          )
            return { output: {} };
          return call(input, options);
        };
        automation.create = async (input) => {
          if (!existsSync(dispatched)) {
            // Lose the acknowledgement before this private transport gate dispatches
            // the native create. GET can honestly observe no row until release.
            writeFileSync(dispatched, JSON.stringify(input));
            throw new NativeTransportError("Private deferred create acknowledgement loss");
          }
          return create(input);
        };
      }
      if (fault === "missed-completion") {
        const call = client.rpc.call.bind(client.rpc);
        client.rpc.call = async (input, options) => {
          if (
            input.method === "claude.auto_resume.reconcile" &&
            !existsSync(process.env.S1_LOG! + ".resume-reconcile")
          )
            return { output: {} };
          return call(input, options);
        };
      }
      if (fault === "missed-start") {
        const subscribe = client.event.subscribe.bind(client.event);
        client.event.subscribe = async function* (options) {
          for await (const event of subscribe(options))
            if (event.type !== "session.execution.started") yield event;
        };
      }
    }
    // Both the sweep and its preflight use the same immediate window, only in this fixture.
    const archiveContext = { ...ctx, options: { ...ctx.options, autoArchiveAfterMs: 0 } };
    // Runs before the guidance hook, which sets up next: reading `needs_user` throws. Hidden from
    // enumeration, so OpenCode's own pass over the tools still works.
    if (process.env.S1_GUIDANCE_FAULT)
      await ctx.session.hook(
        "context",
        (event) => {
          event.tools = new Proxy(event.tools, {
            get(target, property, receiver) {
              if (property === "needs_user") throw new Error("Private tools fault");
              return Reflect.get(target, property, receiver);
            },
            getOwnPropertyDescriptor(target, property) {
              const descriptor = Reflect.getOwnPropertyDescriptor(target, property);
              return descriptor && property === "needs_user"
                ? { ...descriptor, enumerable: false }
                : descriptor;
            },
          });
        },
        { providerID: "claude-agent" },
      );
    const cleanup = await setup(ctx, {
      rpc: [
        {
          methods: {
            "fixture.recovery_state": { input: { type: "object" }, output: {} },
            "fixture.recovery_pointer": { input: { type: "object" }, output: {} },
            "fixture.recovery_sweep": { input: { type: "object" }, output: {} },
            "fixture.recovery_archive_ready": { input: { type: "object" }, output: {} },
            "fixture.release_create": { input: { type: "object" }, output: {} },
            "fixture.catalog_check": { input: { type: "object" }, output: {} },
          },
          handlers: {
            // Where the startup check of the saved model list stands, so a test waits for its end
            // rather than for a guess at how long it runs.
            async "fixture.catalog_check"() {
              const key = Symbol.for("opencode-improved.claude-catalog.v1");
              const globals: typeof globalThis & {
                [key]?: { done?: boolean; running?: unknown; observation?: string };
              } = globalThis;
              const state = globals[key];
              return {
                done: state?.done === true,
                running: state?.running !== undefined,
                observation: state?.observation ?? null,
              };
            },
            async "fixture.recovery_pointer"(input: unknown) {
              const sessionID = string(recordOrEmpty(input).sessionID, "sessionID");
              return {
                value: (await ctx.storage.get(`claude/auto-resume/${sessionID}`)) ?? null,
                held: await hasPoolRecovery(ctx, sessionID),
                admissionPending: await hasPendingPoolAdmission(ctx, sessionID),
              };
            },
            async "fixture.release_create"() {
              const body = JSON.parse(
                readFileSync(process.env.S1_LOG! + ".late-create.json", "utf8"),
              );
              return (await ownService()).experimental.automation.create({
                ...body,
                trigger: { type: "at", at: new Date(Date.now() + 1500).toISOString() },
              });
            },
            async "fixture.recovery_archive_ready"(input: unknown, { signal }) {
              const sessionID = string(recordOrEmpty(input).sessionID, "sessionID");
              const key = `claude/auto-resume/${sessionID}`;
              // The change event is published before the pointer is removed, under this lock.
              if ((await locked(key, () => ctx.storage.get(key), signal)) !== undefined)
                return { hold: "recovery" };
              // The native report does not join the plugin's parallel input observer. Its final
              // snapshot takes the child admission lock, and the automatic sweep does not queue.
              for (const edge of await edges(ctx)) {
                if (edge.sessionID !== sessionID) continue;
                const watcher = runtime.watchers.get(edge.operationID);
                if (!watcher) continue;
                watcher.observation.invalidate();
                for (const fiber of watcher.fibers)
                  await Effect.runPromise(Fiber.await(fiber), { signal });
              }
              const client = await ownService();
              const target = await client.session.get({ sessionID }, { signal });
              if (target.outcome !== "succeeded") return { hold: "outcome" };
              try {
                const inspected = await archive({
                  ctx: archiveContext,
                  target,
                  mode: "automatic",
                  signal,
                });
                return inspected.status === "confirmation-required"
                  ? {}
                  : { hold: "archive_inspection_unsafe" };
              } catch (error) {
                if (!(error instanceof ArchiveError)) throw error;
                return { hold: error.code };
              }
            },
            async "fixture.recovery_sweep"(input: unknown, { signal }) {
              const sessionID = string(recordOrEmpty(input).sessionID, "sessionID");
              const holds: { reason: string; sessionID?: string }[] = [];
              await sweep(archiveContext, 0, signal, (reason, id) => {
                holds.push({ reason, ...(id === undefined ? {} : { sessionID: id }) });
              });
              const client = await ownService();
              const child = await client.session.get({ sessionID }, { signal });
              return { archived: child.time.archived !== undefined, holds };
            },
            async "fixture.recovery_state"(input: unknown) {
              const sessionID = string(recordOrEmpty(input).sessionID, "sessionID");
              const value = await ctx.storage.get(`claude/auto-resume/${sessionID}`);
              const client = await ownService();
              const proof = await observeDescendants(
                ctx,
                client,
                sessionID,
                await activeWork(client),
                AbortSignal.timeout(5000),
              );
              return {
                value: value ?? null,
                chain: (await ctx.storage.get(`claude/auto-resume-chain/${sessionID}`)) ?? null,
                running: proof.running,
                unknown: proof.unknown,
              };
            },
          },
        },
      ],
    });
    if (process.env.S1_DUPLICATE_RECOVERY_HOOK) await registerClaudeAutoResume(ctx);
    // Stands in for the owning proxy: every session was launched on `fixture-account`, and a
    // check records itself and benches the account. `async` answers the two reads as a pool host
    // in another process does, after a request.
    if (process.env.S1_AUTH_FEEDBACK) {
      const benched = new Set<string>();
      const later = process.env.S1_AUTH_FEEDBACK === "async";
      const answer = <T>(value: T) => (later ? Bun.sleep(5).then(() => value) : value);
      setAuthFeedbackTarget({
        launchedAccount: () => answer("fixture-account"),
        async check(accountId) {
          appendFileSync(process.env.S1_LOG! + ".auth-checks", JSON.stringify(accountId) + "\n");
          benched.add(accountId);
        },
        failed: (accountId) => answer(benched.has(accountId)),
      });
    }
    if (process.env.S1_FAKE_SEARCH) {
      await ctx.websearch.transform((editor) => {
        editor.add({
          id: "fixture-search",
          name: "Fixture search",
          async execute(input) {
            appendFileSync(
              process.env.S1_LOG! + ".search-executions",
              JSON.stringify(input) + "\n",
            );
            return [{ url: "https://example.test/result", title: "Fixture result", time: {} }];
          },
        });
      });
    }
    for (const kind of ["context", "compaction", "generate", "title"] as const)
      await ctx.session.hook(
        kind,
        (event) => {
          appendFileSync(
            process.env.S1_LOG! + ".hooks",
            JSON.stringify({
              kind,
              sessionID: event.sessionID,
              instructions: event.options.claudeCodeInstructions,
              tools: safeKeys(() => ("tools" in event ? event.tools : {})),
              system: event.system,
              messages: event.messages,
            }) + "\n",
          );
        },
        { providerID: "claude-agent" },
      );
    await ctx.tool.hook("execute.before", async (event) => {
      if (event.tool !== "read" || !JSON.stringify(event.input).includes("parked.txt")) return;
      appendFileSync(process.env.S1_LOG! + ".tools", JSON.stringify(event.input) + "\n");
      writeFileSync(process.env.S1_LOG! + ".parked", "ready");
      while (!existsSync(process.env.S1_LOG! + ".release")) await Bun.sleep(10);
    });
    return cleanup;
  },
});
