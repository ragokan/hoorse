// Which sidebar groups are collapsed: remembered on this device, one flag per group.
import { signal, Storage } from "nsh";
import type { AgentGroup } from "../agents/status";

export const COLLAPSED_KEY = "@trustme:sidebar-collapsed";

const collapsed = signal<Readonly<Partial<Record<AgentGroup, boolean>>>>({});
let loaded: Promise<void> | null = null;

function parse(raw: string | null | undefined): Partial<Record<AgentGroup, boolean>> {
  if (!raw) return {};
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object") return {};
    const out: Partial<Record<AgentGroup, boolean>> = {};
    for (const id of ["needs", "review", "progress", "available"] as const) {
      if ((value as Record<string, unknown>)[id] === true) out[id] = true;
    }
    return out;
  } catch (error) {
    console.warn("[trustme] the saved sidebar groups could not be read", error);
    return {};
  }
}

/** Reads the saved flags once; a group toggled before they arrive keeps its new state. */
export function loadCollapsed(): Promise<void> {
  loaded ??= Storage.getItem(COLLAPSED_KEY)
    .then((raw) => {
      collapsed.set({ ...parse(raw), ...collapsed() });
    })
    .catch((error: unknown) => console.warn("[trustme] the sidebar groups could not be loaded", error));
  return loaded;
}

export function isCollapsed(group: AgentGroup): boolean {
  return collapsed()[group] === true;
}

export function toggleCollapsed(group: AgentGroup): void {
  const next = { ...collapsed(), [group]: !collapsed()[group] };
  collapsed.set(next);
  void Storage.setItem(COLLAPSED_KEY, JSON.stringify(next)).catch((error: unknown) =>
    console.warn("[trustme] the sidebar groups could not be saved", error),
  );
}

/** Tests: forget what this run loaded. */
export function resetCollapsedForTests(): void {
  collapsed.set({});
  loaded = null;
}
