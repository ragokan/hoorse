// The Command Center's open state and the rows its sources contribute (`commandCenterOpen` / `commandCenterScope`,
// store.ts and provider.tsx). Opening reports to the shell (`setCommandCenterOpen`), so shortcuts
// conditioned on a closed palette stand down.
import { cleanup, computed, signal, type Accessor } from "nsh";
import { setCommandCenterOpen } from "../../app";
import { compareText, sameValue } from "../../core";
import type { CommandCenterContribution, CommandCenterContributionSnapshot } from "./logic/contributions";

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

interface Row {
  /** The newest equivalent of `listed`, whose callback it runs: sources rebuild `run` each time. */
  latest: CommandCenterContribution;
  listed: CommandCenterContribution;
}
interface Source {
  rows: ReadonlyMap<string, Row>;
  loading: boolean;
}

const sources = new Map<string, Accessor<Source>>();
const sourcesRevision = signal(0);
// Sources come and go from component bodies and cleanups, where a signal must not be written: readers hear of it
// after that run, once for all of them.
let revisionQueued = false;
function sourcesChanged(): void {
  if (revisionQueued) return;
  revisionQueued = true;
  setTimeout(() => {
    revisionQueued = false;
    sourcesRevision.update((revision) => revision + 1);
  }, 0);
}

function byRank(left: CommandCenterContribution, right: CommandCenterContribution): number {
  return left.groupRank - right.groupRank || compareText(left.group, right.group) || left.rank - right.rank || compareText(left.id, right.id);
}

/** Every contributed row, sorted (reactive). A closed palette keeps the rows it had, for its closing animation. */
export const commandCenterContributions = computed<CommandCenterContributionSnapshot>(
  (previous) => {
    sourcesRevision();
    if (!listingSignal()) return previous ?? { contributions: [], loading: false };
    const read = [...sources.values()].map((source) => source());
    return {
      contributions: read.flatMap((source) => [...source.rows.values()].map((row) => row.listed)).sort(byRank),
      loading: read.some((source) => source.loading),
    };
  },
  {
    // Equivalent rows keep their objects (below), so an unchanged list notifies no one.
    equals: (a, b) => a.loading === b.loading && a.contributions.length === b.contributions.length && a.contributions.every((row, index) => row === b.contributions[index]),
  },
);

/**
 * `useCommandCenterActions`: call in a component body. While `enabled()` holds, the
 * palette lists `actions()` under `sourceId`; all inputs are tracked, and the source goes with
 * the component. `loading()`: still resolving what it will list, before it is enabled or with part of
 * its list; the Command Center has not settled, so its selection keeps following the first result.
 */
export function useCommandCenterActions(input: {
  sourceId: string;
  enabled: () => boolean;
  actions: () => readonly CommandCenterContribution[];
  loading?: () => boolean;
}): void {
  // A closed palette follows nothing: the rows read the whole session tree, and every chat switch and session change
  // would list them again.
  const source = computed<Source>((previous) => {
    if (!listingSignal()) return previous ?? { rows: new Map(), loading: false };
    const loading = input.loading?.() === true;
    const rows = new Map<string, Row>();
    for (const next of input.enabled() ? input.actions() : []) {
      const id = `${input.sourceId}:${next.id}`;
      if (rows.has(next.id)) throw new Error(`Duplicate Command Center contribution id: ${id}`);
      let row = previous?.rows.get(next.id);
      if (!row || !sameValue({ ...row.latest, run: undefined }, { ...next, run: undefined })) {
        const made: Row = { latest: next, listed: { ...next, id, run: () => made.latest.run() } };
        row = made;
      }
      row.latest = next;
      rows.set(next.id, row);
    }
    return { rows, loading };
  });
  // By sourceId, the newest wins: two composer panes contribute under one id.
  sources.set(input.sourceId, source);
  sourcesChanged();
  cleanup(() => {
    if (sources.get(input.sourceId) !== source) return;
    sources.delete(input.sourceId);
    sourcesChanged();
  });
}
