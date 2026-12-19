import { Plugin } from "@opencode/plugin/effect";
import { Effect, Schema } from "effect";
import { pluginService, shutdownPluginService } from "../../service";

const key = Symbol.for("opencode-improved.test.lifecycle");
const globals = globalThis as typeof globalThis & {
  [key]?: { starts: number; aborted: number; released: number; locations: number };
};
const state = (globals[key] ??= { starts: 0, aborted: 0, released: 0, locations: 0 });

export default Plugin.define({
  id: "effect-lifecycle",
  effect: (ctx) =>
    Effect.gen(function* () {
      const owner = pluginService();
      if (state.starts === 0) {
        const url = ctx.options.probeUrl;
        if (typeof url !== "string") return yield* Effect.die("Missing test probe URL");
        owner.add(() => {
          state.released++;
        });
        owner.add(() => {
          throw new Error("Injected process cleanup failure");
        });
        owner.fork(
          Effect.tryPromise({
            try: async (signal) => {
              signal.addEventListener(
                "abort",
                () => {
                  state.aborted++;
                },
                { once: true },
              );
              await (await fetch(url, { signal })).text();
            },
            catch: (error) => error,
          }),
        );
        state.starts++;
      }
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          state.locations++;
        }),
      );
      yield* ctx.rpc
        .register(
          {
            id: "effect-lifecycle",
            methods: {
              state: { input: Schema.Null, output: Schema.Unknown },
              shutdown: { input: Schema.Null, output: Schema.Unknown },
              late: { input: Schema.Null, output: Schema.Unknown },
            },
            events: {},
          },
          {
            state: () => Effect.sync(() => ({ ...state, closed: owner.closed })),
            shutdown: () =>
              Effect.promise(async () => {
                try {
                  await shutdownPluginService();
                  return { failed: false };
                } catch (error) {
                  return {
                    failed: error instanceof AggregateError,
                    errors:
                      error instanceof AggregateError
                        ? error.errors.map((failure: unknown) => String(failure))
                        : [],
                    ...state,
                    closed: owner.closed,
                  };
                }
              }),
            late: () =>
              Effect.sync(() => {
                try {
                  pluginService().fork(Effect.void);
                  return { refused: false };
                } catch {
                  return { refused: true };
                }
              }),
          },
        )
        .pipe(Effect.orDie);
      return undefined;
    }),
});
