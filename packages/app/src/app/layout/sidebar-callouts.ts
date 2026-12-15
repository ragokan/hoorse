// The sidebar's callouts (contexts/sidebar-callout-state.ts + sidebar-callout-context.tsx): features show
// a card under the session list, the sidebar draws the one with the highest priority (the earliest shown
// among equals). A callout with a `dismissalKey` stays dismissed across launches (Storage), and shows only
// once the stored dismissals have loaded.
import { batch, signal, untracked } from "nsh";
import { readJson, STORAGE_KEYS, writeJson } from "../storage";

export interface SidebarCalloutAction {
  label: string;
  onPress: () => void;
  variant?: "primary" | "secondary";
  disabled?: boolean;
  testID?: string;
}

export interface SidebarCalloutOptions {
  id: string;
  /** Dismissing records this key, so the callout stays dismissed across launches. */
  dismissalKey?: string;
  title: string;
  /** Lines of muted text under the title. */
  description?: string | readonly string[];
  /** At most two show. */
  actions?: readonly SidebarCalloutAction[];
  /** `false`: no X. */
  dismissible?: boolean;
  priority?: number;
  onDismiss?: () => void;
  testID?: string;
  /** Also shown on iOS and Android and in every compact sidebar. Callouts about the desktop app leave it unset. */
  native?: boolean;
}

export interface SidebarCalloutEntry extends SidebarCalloutOptions {
  priority: number;
  order: number;
  token: number;
}

const callouts = signal<readonly SidebarCalloutEntry[]>([]);
const dismissedKeys = signal<ReadonlySet<string>>(new Set());
const dismissalsLoaded = signal(false);
let nextOrder = 0;
let nextToken = 0;
let loading: Promise<void> | null = null;

function normalizeKey(key: string | undefined): string | null {
  const trimmed = key?.trim();
  return trimmed ? trimmed : null;
}

/** Reads the stored dismissals once (the first `showSidebarCallout`); an unreadable store counts as none. */
function loadDismissals(): void {
  loading ??= readJson(STORAGE_KEYS.sidebarCalloutDismissals).then((stored) => {
    const keys = Array.isArray(stored) ? stored.filter((key): key is string => typeof key === "string") : [];
    batch(() => {
      dismissedKeys.set(new Set([...keys, ...untracked(dismissedKeys)]));
      dismissalsLoaded.set(true);
    });
  });
}

/**
 * Shows `callout`, or replaces the one shown with its id (keeping its place among equals). Returns the
 * remover: it removes this showing only, never a later one with the same id.
 */
export function showSidebarCallout(callout: SidebarCalloutOptions): () => void {
  loadDismissals();
  const token = ++nextToken;
  const list = untracked(callouts);
  const existing = list.find((entry) => entry.id === callout.id);
  const entry: SidebarCalloutEntry = { ...callout, priority: callout.priority ?? 0, order: existing?.order ?? ++nextOrder, token };
  callouts.set(existing ? list.map((e) => (e.id === callout.id ? entry : e)) : [...list, entry]);
  return () => {
    const current = untracked(callouts);
    const next = current.filter((e) => e.id !== callout.id || e.token !== token);
    if (next.length !== current.length) callouts.set(next);
  };
}

/** The X: removes the callout, records its dismissal key, and calls its `onDismiss`. */
export function dismissSidebarCallout(id: string): void {
  const list = untracked(callouts);
  const dismissed = list.find((entry) => entry.id === id);
  if (!dismissed) return;
  callouts.set(list.filter((entry) => entry.id !== id));
  const key = normalizeKey(dismissed.dismissalKey);
  if (key) {
    const keys = new Set([...untracked(dismissedKeys), key]);
    dismissedKeys.set(keys);
    void writeJson(STORAGE_KEYS.sidebarCalloutDismissals, [...keys]);
  }
  dismissed.onDismiss?.();
}

/**
 * The callout the sidebar shows (reactive), or null. `nativeOnly` keeps only callouts marked `native`:
 * iOS, Android and every compact sidebar pass it.
 */
export function activeSidebarCallout(options: { nativeOnly?: boolean } = {}): SidebarCalloutEntry | null {
  const loaded = dismissalsLoaded();
  const dismissed = dismissedKeys();
  const visible = callouts().filter((entry) => {
    if (options.nativeOnly && entry.native !== true) return false;
    const key = normalizeKey(entry.dismissalKey);
    return !key || (loaded && !dismissed.has(key));
  });
  if (!visible.length) return null;
  return [...visible].sort((a, b) => b.priority - a.priority || a.order - b.order)[0] ?? null;
}

/** Tests: forget every callout and dismissal, as at launch (the stored dismissals load again). */
export function resetSidebarCallouts(): void {
  batch(() => {
    callouts.set([]);
    dismissedKeys.set(new Set());
    dismissalsLoaded.set(false);
  });
  loading = null;
}
