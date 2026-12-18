// Checklist ticks and spec decisions (sendMessage) on the app side. Ticks go to the Trustme
// plugin's `trustme.genui.tick` RPC over the app's plugin tunnel (the same opencode-improved RPC
// route other Trustme calls use); the tick is shown at once (optimistic), and rolled back if the
// RPC fails. Shared ticks live in the message metadata (metadata.trustme.ticks) and are announced
// by the daemon's `trustme.genui.ticked` event: local overrides keep a press immediate while the
// timeline catches up, and the broadcast keeps every viewer in step.
// sendMessage: the first press on a call wins locally; later presses are refused.
import { signal } from "nsh";
import type { HostStore } from "../../core";
import type { GenuiTickInput } from "@hoorse/protocol/trustme/genui";
import { tickInMetadata, trustmeTicks } from "@hoorse/protocol/trustme/genui";

export interface GenuiTransport {
  tick(host: HostStore, input: GenuiTickInput): Promise<void>;
}

let transport: GenuiTransport | null = null;
/** Tests or a host shell can supply the tick transport; null restores the plugin RPC. */
export function setGenuiTransport(next: GenuiTransport | null): void {
  transport = next;
}

const overrides = signal<Readonly<Record<string, boolean>>>({});
const live = signal<Readonly<Record<string, boolean>>>({});
const liveVersion = new Map<string, number>();
const pending = new Map<string, number>();
const winners = signal<Readonly<Record<string, { label: string; at: number }>>>({});
const watched = new WeakSet<HostStore>();

function keyOf(sessionId: string, partId: string, key: string): string {
  return `${sessionId}\u0000${partId}\u0000${key}`;
}
function actionKey(sessionId: string, partId: string): string {
  return `${sessionId}\u0000${partId}`;
}
function actionPrefix(sessionId: string, partId: string): string {
  return `${sessionId}\u0000${partId}\u0000`;
}

/**
 * Follows the daemon's `trustme.genui.ticked` broadcasts on this host, so ticks saved by another
 * viewer show here before this client re-reads the message. Idempotent per host.
 */
export function watchGenuiTicks(host: HostStore): void {
  if (watched.has(host)) return;
  watched.add(host);
  host.events.subscribe((frame) => {
    if (frame.type !== "event") return;
    const event = frame.event as { type?: unknown; data?: unknown };
    if (event.type !== "trustme.genui.ticked") return;
    const data = event.data as { sessionId?: unknown; partId?: unknown; key?: unknown; checked?: unknown } | undefined;
    if (!data || typeof data.sessionId !== "string" || typeof data.partId !== "string" || typeof data.key !== "string") return;
    if (typeof data.checked !== "boolean") return;
    const id = keyOf(data.sessionId, data.partId, data.key);
    live.set({ ...live(), [id]: data.checked });
    liveVersion.set(id, (liveVersion.get(id) ?? 0) + 1);
    // A broadcast is every viewer's truth now: the local optimistic value has done its job.
    if (id in overrides()) {
      const next = { ...overrides() };
      delete next[id];
      overrides.set(next);
    }
  });
}

/** The displayed tick: a local override wins over a broadcast, which wins over the message annotation. */
export function tickValue(
  sessionId: string,
  partId: string,
  key: string,
  metadata: Readonly<Record<string, unknown>> | undefined,
): boolean | undefined {
  const id = keyOf(sessionId, partId, key);
  const override = overrides()[id];
  if (override !== undefined) return override;
  const broadcast = live()[id];
  if (broadcast !== undefined) return broadcast;
  return tickInMetadata(metadata, partId, key);
}

/** Ticks stored on a message for one part, with broadcasts and local overrides applied. */
export function partTicks(
  sessionId: string,
  partId: string,
  metadata: Readonly<Record<string, unknown>> | undefined,
): Record<string, boolean> {
  const out: Record<string, boolean> = { ...(trustmeTicks(metadata)[partId] ?? {}) };
  const prefix = actionPrefix(sessionId, partId);
  for (const [id, value] of Object.entries(live()))
    if (id.startsWith(prefix)) out[id.slice(prefix.length)] = value;
  for (const [id, value] of Object.entries(overrides()))
    if (id.startsWith(prefix)) out[id.slice(prefix.length)] = value;
  return out;
}

async function defaultTick(host: HostStore, input: GenuiTickInput): Promise<void> {
  await host.api.rpc<unknown>("trustme.genui.tick", input);
}

/**
 * Saves a tick: optimistic locally, then through the Trustme plugin RPC. Resolves false when the
 * tick was refused or could not be saved (the optimistic value is rolled back first).
 */
export async function requestTick(host: HostStore, input: GenuiTickInput): Promise<boolean> {
  watchGenuiTicks(host);
  const id = keyOf(input.sessionId, input.partId, input.key);
  const previous = overrides()[id];
  const seen = liveVersion.get(id) ?? 0;
  const sequence = (pending.get(id) ?? 0) + 1;
  pending.set(id, sequence);
  overrides.set({ ...overrides(), [id]: input.checked });
  try {
    await (transport ?? { tick: defaultTick }).tick(host, input);
    return true;
  } catch {
    // Roll back unless a broadcast superseded this press meanwhile; the live value is the truth then.
    if (pending.get(id) === sequence && (liveVersion.get(id) ?? 0) === seen) {
      const next = { ...overrides() };
      if (previous === undefined) delete next[id];
      else next[id] = previous;
      overrides.set(next);
    }
    return false;
  } finally {
    if (pending.get(id) === sequence) pending.delete(id);
  }
}

/** The winner of a spec's one decision, when one was pressed in this app session. */
export function actionWinner(sessionId: string, partId: string) {
  return winners()[actionKey(sessionId, partId)];
}

/** Claims a decision; false when another press already won it. */
export function claimAction(sessionId: string, partId: string, label: string): boolean {
  const key = actionKey(sessionId, partId);
  if (winners()[key]) return false;
  winners.set({ ...winners(), [key]: { label, at: Date.now() } });
  return true;
}

/** Gives a claim back when the prompt could not be sent, so the person can try again. */
export function releaseAction(sessionId: string, partId: string): void {
  const key = actionKey(sessionId, partId);
  if (!winners()[key]) return;
  const next = { ...winners() };
  delete next[key];
  winners.set(next);
}

/** Tests: forget local ticks and decisions. */
export function resetGenuiState(): void {
  overrides.set({});
  live.set({});
  pending.clear();
  winners.set({});
}
