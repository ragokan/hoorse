import { compareText } from "../../../core";
import type {
  CommandCenterContribution,
  CommandCenterContributionSnapshot,
  CommandCenterRegistration,
  CommandCenterRegistrationOwner,
} from "./contributions";

export interface CommandCenterRegistry {
  getSnapshot(): CommandCenterContributionSnapshot;
  subscribe(listener: () => void): () => void;
  replace(registration: CommandCenterRegistration): void;
  remove(owner: CommandCenterRegistrationOwner): void;
}

/** A listed contribution, kept while its registered successors stay equivalent. */
interface PublishedContribution {
  /** The latest registered equivalent; the listed contribution runs its callback. */
  latest: CommandCenterContribution;
  listed: CommandCenterContribution;
}

interface ActiveRegistration {
  owner: CommandCenterRegistrationOwner;
  contributions: readonly CommandCenterContribution[];
  published: ReadonlyMap<string, PublishedContribution>;
  loading: boolean;
}

const EMPTY_SNAPSHOT: CommandCenterContributionSnapshot = { contributions: [], loading: false };

function contributionId(sourceId: string, id: string): string {
  return `${sourceId}:${id}`;
}

function compareContributions(left: CommandCenterContribution, right: CommandCenterContribution): number {
  if (left.groupRank !== right.groupRank) return left.groupRank - right.groupRank;
  const groupDelta = compareText(left.group, right.group);
  if (groupDelta !== 0) return groupDelta;
  if (left.rank !== right.rank) return left.rank - right.rank;
  return compareText(left.id, right.id);
}

function sameContributions(
  left: readonly CommandCenterContribution[],
  right: readonly CommandCenterContribution[],
): boolean {
  return left.length === right.length && left.every((item, index) => item === right[index]);
}

/** Structural equality of plain data (fast-deep-equal): functions and other objects compare by identity. */
function sameValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  if (Array.isArray(left)) {
    const other = right as unknown[];
    return left.length === other.length && left.every((item, index) => sameValue(item, other[index]));
  }
  if (Object.getPrototypeOf(left) !== Object.prototype || Object.getPrototypeOf(right) !== Object.prototype) return false;
  const a = left as Record<string, unknown>;
  const b = right as Record<string, unknown>;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && sameValue(a[key], b[key]));
}

/** Registrations rebuild `run` each time; anything else that differs changes the row. */
function equivalent(left: CommandCenterContribution, right: CommandCenterContribution): boolean {
  return sameValue({ ...left, run: undefined }, { ...right, run: undefined });
}

function publishContribution(
  sourceId: string,
  contribution: CommandCenterContribution,
  previous: PublishedContribution | undefined,
): PublishedContribution {
  if (previous && equivalent(previous.latest, contribution)) {
    previous.latest = contribution;
    return previous;
  }
  const published: PublishedContribution = {
    latest: contribution,
    listed: {
      ...contribution,
      id: contributionId(sourceId, contribution.id),
      run: () => published.latest.run(),
    },
  };
  return published;
}

export function createCommandCenterRegistry(): CommandCenterRegistry {
  const registrations = new Map<string, ActiveRegistration>();
  const listeners = new Set<() => void>();
  let snapshot = EMPTY_SNAPSHOT;

  function publish(): void {
    const contributions: CommandCenterContribution[] = [];
    const ids = new Set<string>();
    let loading = false;

    for (const registration of registrations.values()) {
      loading ||= registration.loading;
      for (const { listed } of registration.published.values()) {
        if (ids.has(listed.id)) {
          throw new Error(`Duplicate Command Center contribution id: ${listed.id}`);
        }
        ids.add(listed.id);
        contributions.push(listed);
      }
    }
    contributions.sort(compareContributions);

    // Equivalent registrations keep their listed objects, so an unchanged list notifies no one.
    if (sameContributions(snapshot.contributions, contributions) && snapshot.loading === loading) return;
    snapshot = contributions.length === 0 && !loading ? EMPTY_SNAPSHOT : { contributions, loading };
    for (const listener of listeners) listener();
  }

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    replace(registration) {
      const { sourceId } = registration.owner;
      const current = registrations.get(sourceId);
      const loading = registration.loading === true;
      if (
        current?.owner.token === registration.owner.token &&
        current.loading === loading &&
        sameContributions(current.contributions, registration.contributions)
      ) {
        return;
      }
      const ids = new Set<string>();
      for (const contribution of registration.contributions) {
        if (ids.has(contribution.id))
          throw new Error(`Duplicate Command Center contribution id: ${contributionId(sourceId, contribution.id)}`);
        ids.add(contribution.id);
      }
      const published = new Map<string, PublishedContribution>();
      for (const contribution of registration.contributions) {
        published.set(contribution.id, publishContribution(sourceId, contribution, current?.published.get(contribution.id)));
      }
      registrations.set(sourceId, { owner: registration.owner, contributions: registration.contributions, published, loading });
      publish();
    },
    remove(owner) {
      const current = registrations.get(owner.sourceId);
      if (current?.owner.token !== owner.token) return;
      registrations.delete(owner.sourceId);
      publish();
    },
  };
}