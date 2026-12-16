// Usage's shared state: the device's usage preferences (stored in device settings), the sidebar host
// (the saved `usage.serverId`, else the first host) and the minute clock relative times follow.
// Also the Usage modal's open state.
import { signal } from "nsh";
import { deviceSettings, updateDeviceSettings } from "../../app";
import { hostsByAge, type Core } from "../../core";
import { parseUsagePreferences, type UsagePreferences } from "../../core/ext";

let parsedUsageRaw: ReturnType<typeof deviceSettings>["usage"] | undefined;
let parsedUsage: UsagePreferences | undefined;

/** The usage preferences, validated (`pins` entries of another shape are dropped). Tracked. */
export function usagePreferences(): UsagePreferences {
  const raw = deviceSettings().usage;
  if (raw !== parsedUsageRaw || parsedUsage === undefined) {
    parsedUsageRaw = raw;
    parsedUsage = parseUsagePreferences(raw);
  }
  return parsedUsage;
}

export function updateUsagePreferences(update: (current: UsagePreferences) => UsagePreferences): void {
  const next = update(usagePreferences());
  updateDeviceSettings({ usage: { ...next, pins: next.pins ? [...next.pins] : null } });
}

/** The hosts Usage can show, oldest registration first, and the one it shows (useSidebarHost). */
export function usageHostSelection(core: Core) {
  const hosts = hostsByAge(core);
  const saved = usagePreferences().serverId;
  const host = hosts.find((candidate) => candidate.id === saved) ?? hosts[0] ?? null;
  return {
    hosts,
    host,
    serverId: host?.id ?? null,
    select: (serverId: string) => updateUsagePreferences((current) => ({ ...current, serverId })),
  };
}

// ── The minute clock ─────────────────────────────────────────────────────────────────────────────

const MINUTE_MS = 60_000;
const now = signal(Date.now());
let tickers = 0;
let first: ReturnType<typeof setTimeout> | undefined;
let timer: ReturnType<typeof setInterval> | undefined;
const tick = () => now.set(Date.now());

/** The current time, updated every minute while some view holds `holdMinuteClock()`. Tracked. */
export function minuteNow(): number {
  return now();
}

/**
 * Keeps the minute clock running; returns the release. The first hold catches up at once, then the
 * clock moves on the wall clock's minute, so every label flips together.
 */
export function holdMinuteClock(): () => void {
  if (tickers++ === 0) {
    tick();
    first = setTimeout(() => {
      first = undefined;
      tick();
      timer = setInterval(tick, MINUTE_MS);
    }, MINUTE_MS - (Date.now() % MINUTE_MS));
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--tickers === 0) {
      clearTimeout(first);
      clearInterval(timer);
      first = undefined;
      timer = undefined;
    }
  };
}

// ── The modal's open state ───────────────────────────────────────────────────────────────────────

const modalOpen = signal(false);

/** Whether the Usage modal shows (tracked). */
export function usageModalOpen(): boolean {
  return modalOpen();
}

/** Opens the Usage modal over the current screen (the sidebar footer, `usage.open`, the palette). */
export function openUsageModal(): void {
  modalOpen.set(true);
}

export function closeUsageModal(): void {
  modalOpen.set(false);
}
