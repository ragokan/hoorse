// Full, valid client objects for fixtures and dev entries. Each builder fills the keys the client's type
// requires with inert values and takes the ones the caller cares about.
import type { JsonValue } from "@opencode/client";
import type { Agent, CatalogModel, Provider, TokenUsage, ToolState } from "../types";

/** All four counters, zero unless given. */
export function fixtureTokens(init: { input?: number; output?: number; reasoning?: number; cache?: { read?: number; write?: number } } = {}): TokenUsage {
  return {
    input: init.input ?? 0,
    output: init.output ?? 0,
    reasoning: init.reasoning ?? 0,
    cache: { read: init.cache?.read ?? 0, write: init.cache?.write ?? 0 },
  };
}

export function fixtureAgent(init: Pick<Agent, "id" | "name"> & Partial<Agent>): Agent {
  return { mode: "primary", hidden: false, request: { settings: {}, headers: {}, body: {} }, permissions: [], ...init };
}

export function fixtureProvider(init: Pick<Provider, "id" | "name"> & Partial<Provider>): Provider {
  return { activation: "auto", package: "fixture", ...init };
}

/** An active, enabled model with no variants, cost or limits (the picker and the catalog treat a zero limit as none). */
export function fixtureModel(init: Pick<CatalogModel, "id" | "providerID" | "name"> & Partial<CatalogModel>): CatalogModel {
  return {
    modelID: init.id,
    capabilities: { tools: true, input: ["text"], output: ["text"] },
    variants: [],
    time: { released: 0 },
    cost: [],
    status: "active",
    enabled: true,
    limit: { context: 0, output: 0 },
    ...init,
  };
}

/** A completed tool call whose output is one text block. */
export function fixtureCompleted(input: Record<string, JsonValue>, output: string, metadata: Record<string, JsonValue> = {}): ToolState {
  return { status: "completed", input, content: [{ type: "text", text: output }], metadata };
}
