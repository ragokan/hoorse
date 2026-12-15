// The speed last chosen per standard model, so picking it again comes back at that speed: a persisted
// record of model key to tier id, written over the hydrated record once it loads.
import { Storage } from "nsh";
import { type ModelRef, modelKey } from "../../core";

const KEY = "@hoorse:composer-model-speeds";

let saved: Record<string, string> = {};
// Keep early choices visible, then write them over the hydrated record in one update.
let pending: Record<string, string> | undefined = {};

function parse(raw: string | null): Record<string, string> {
  if (!raw) return {};
  try {
    const value = (JSON.parse(raw) as { state?: unknown }).state;
    if (!value || typeof value !== "object") return {};
    return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  } catch {
    return {};
  }
}

const write = () => Storage.setItem(KEY, JSON.stringify({ state: saved, version: 0 })).catch(() => {});

void Storage.getItem(KEY)
  .catch(() => null)
  .then((raw) => {
    const selected = pending;
    pending = undefined;
    saved = { ...parse(raw), ...selected };
    if (selected && Object.keys(selected).length) void write();
  });

export function rememberedModelSpeed(model: ModelRef): string | undefined {
  const key = modelKey(model);
  return pending?.[key] ?? saved[key];
}

export function rememberModelSpeed(base: ModelRef, id: string): void {
  const key = modelKey(base);
  if (pending) {
    pending[key] = id;
    return;
  }
  saved = { ...saved, [key]: id };
  void write();
}
