// The Command Center's open state and contribution registry (`commandCenterOpen` / `commandCenterScope`,
// store.ts and provider.tsx). Opening reports to the shell (`setCommandCenterOpen`), so shortcuts
// conditioned on a closed palette stand down.
import { cleanup, effect, signal } from "nsh";
import { setCommandCenterOpen } from "../../app";
import type { CommandCenterContribution, CommandCenterContributionSnapshot } from "./logic/contributions";
import { createCommandCenterRegistry } from "./logic/registry";

export type CommandCenterScope = "files" | null;

const openSignal = signal(false);
/** Open, set just before `openSignal`: the sources below list their rows first, so the palette opens with them. */
const listingSignal = signal(false);
const scopeSignal = signal<CommandCenterScope>(null);

/** Whether the palette is open (reactive). */
export const commandCenterIsOpen = (): boolean => openSignal();
/** "files" while the palette was opened for Quick-open files (reactive). */
export const commandCenterScope = (): CommandCenterScope => scopeSignal();

export function setCommandCenterScope(scope: CommandCenterScope): void {
  scopeSignal.set(scope);
}

export function openCommandCenter(mode: "all" | "files" = "all"): void {
  scopeSignal.set(mode === "files" ? "files" : null);
  listingSignal.set(true);
  snapshotSignal.set(commandCenterRegistry.getSnapshot());
  openSignal.set(true);
  setCommandCenterOpen(true);
}

export function closeCommandCenter(): void {
  openSignal.set(false);
  listingSignal.set(false);
  setCommandCenterOpen(false);
}

export function toggleCommandCenter(): void {
  if (openSignal()) closeCommandCenter();
  else openCommandCenter("all");
}

// ── Contributions ────────────────────────────────────────────────────────────────────────────────

export const commandCenterRegistry = createCommandCenterRegistry();
const snapshotSignal = signal<CommandCenterContributionSnapshot>(commandCenterRegistry.getSnapshot());
// Registrations come from effects (useCommandCenterActions). The signal is written after that run, once for all of
// its registrations: written inside it, each one would run the graph again from within the run. A timer, not a
// promise: the host runs a promise's callback right after the effect's function returns, still inside the run.
let publishQueued = false;
commandCenterRegistry.subscribe(() => {
  if (publishQueued) return;
  publishQueued = true;
  setTimeout(() => {
    publishQueued = false;
    snapshotSignal.set(commandCenterRegistry.getSnapshot());
  }, 0);
});

/** Every registered contribution, sorted (reactive). */
export const commandCenterContributions = (): CommandCenterContributionSnapshot => snapshotSignal();

const noContributions: readonly CommandCenterContribution[] = [];

/**
 * `useCommandCenterActions`: call in a component body. While `enabled()` holds, the
 * palette lists `actions()` under `sourceId`; all inputs are tracked, and the registration goes with
 * the component. `loading()`: still resolving what it will list, before it is enabled or with part of
 * its list; the Command Center has not settled, so its selection keeps following the first result.
 */
export function useCommandCenterActions(input: {
  sourceId: string;
  enabled: () => boolean;
  actions: () => readonly CommandCenterContribution[];
  loading?: () => boolean;
}): void {
  const owner = { sourceId: input.sourceId, token: Symbol(input.sourceId) };
  // Replace in place: removing first would publish the list without this source in between, and drop
  // the listed objects that equal actions keep. A closed palette follows nothing: its rows read the whole session tree,
  // and every chat switch and session change would list them again.
  effect(() => {
    if (!listingSignal()) return;
    const loading = input.loading?.() === true;
    if (input.enabled()) commandCenterRegistry.replace({ owner, contributions: input.actions(), loading });
    else if (loading) commandCenterRegistry.replace({ owner, contributions: noContributions, loading });
    else commandCenterRegistry.remove(owner);
  });
  cleanup(() => commandCenterRegistry.remove(owner));
}
