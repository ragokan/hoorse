import type { Plugin } from "@opencode/plugin";
import { ArkErrors } from "arktype/runtime";
import { Effect } from "effect";
import { FallbackOptions } from "#aot/src/model-fallback/model-fallback.schema.js";
import {
  chainOf,
  formatReference,
  modelKey,
  nextModel,
  parseReference,
  type ModelRef,
} from "./chains";

const DEFAULT_COOLDOWN_SECONDS = 300;
/** Per session: the model it had before its first fallback, and the fallback it is on now. */
const SWITCHED = "model-fallback.switched/";

const key = Symbol.for("opencode-improved.model-fallback.v1");
const globals = globalThis as typeof globalThis & { [key]?: Map<string, number> };
/** When each model's cooldown ends. Every Location's sessions share it. */
const cooldowns = () => (globals[key] ??= new Map());

interface Switched {
  home: string;
  active: string;
}
function readSwitched(value: unknown): Switched | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const home: unknown = Reflect.get(value, "home");
  const active: unknown = Reflect.get(value, "active");
  return typeof home === "string" && typeof active === "string" ? { home, active } : undefined;
}

/** OpenCode records the default variant by name; a reference omits it. */
function reference(model: { providerID: string; id: string; variant?: string | undefined }) {
  const ref: ModelRef = { providerID: model.providerID, id: model.id };
  if (model.variant !== undefined && model.variant !== "default") ref.variant = model.variant;
  return ref;
}

const log = (entry: Record<string, unknown>) => Effect.runSync(Effect.logInfo(entry));

/**
 * Moves a session along its model's chain when a request fails, and back at a later prompt once
 * the cooldown of the model it started on has ended (README, Model fallback).
 */
export async function registerModelFallback(ctx: Plugin.Context) {
  const raw: unknown = Reflect.get(ctx.options ?? {}, "modelFallback");
  if (raw === undefined) return;
  const options = FallbackOptions(structuredClone(raw));
  if (options instanceof ArkErrors) {
    Effect.runSync(
      Effect.logWarning({ code: "model_fallback.invalid_options", reason: options.summary }),
    );
    return;
  }
  const chains = options.chains.map((chain) => chain.map(parseReference));
  const cooldown = (options.cooldownSeconds ?? DEFAULT_COOLDOWN_SECONDS) * 1000;
  const cooling = cooldowns();
  const until = (model: string) => cooling.get(model) ?? 0;

  async function available() {
    const models = new Map<string, readonly string[]>();
    for (const model of (await ctx.model.list()).data)
      if (model.enabled)
        models.set(
          modelKey(model),
          model.variants.map((variant) => variant.id),
        );
    return models;
  }

  // Any failure OpenCode offers for a retry moves on, whether or not it would retry it itself.
  await ctx.session.hook("retry", async (event) => {
    const failed = reference(event.model);
    const chain = chainOf(chains, failed);
    if (!chain) return;
    const now = Date.now();
    const failedKey = modelKey(failed);
    const wait = Math.max(cooldown, event.error.retryAfterMs ?? 0);
    cooling.set(failedKey, Math.max(until(failedKey), now + wait));
    const next = nextModel(chain, failed, await available(), until, now);
    if (!next) return;
    const stored = readSwitched(await ctx.storage.get(SWITCHED + event.sessionID));
    const switched: Switched = {
      home: stored?.home ?? formatReference(failed),
      active: formatReference(next),
    };
    await ctx.storage.set(SWITCHED + event.sessionID, { ...switched });
    // OpenCode's retry resolves the Session's model again, so the new model serves this turn.
    await ctx.session.switchModel({ sessionID: event.sessionID, model: next });
    event.decision = { retry: true, delay: 0 };
    log({
      code: "model_fallback.switched",
      sessionID: event.sessionID,
      from: formatReference(failed),
      to: switched.active,
      error: event.error.type,
    });
  });

  // Model resolution follows admission, so a switch here serves the prompt being admitted.
  await ctx.session.hook("prompt", async (event) => {
    const stored = readSwitched(await ctx.storage.get(SWITCHED + event.sessionID));
    if (!stored) return;
    const home = parseReference(stored.home);
    if (until(modelKey(home)) > Date.now()) return;
    await ctx.storage.remove(SWITCHED + event.sessionID);
    const session = await ctx.session.get({ sessionID: event.sessionID });
    // A model picked by hand since the fallback stays.
    if (!session.model || formatReference(reference(session.model)) !== stored.active) return;
    await ctx.session.switchModel({ sessionID: event.sessionID, model: home });
    log({
      code: "model_fallback.restored",
      sessionID: event.sessionID,
      from: stored.active,
      to: stored.home,
    });
  });
}
