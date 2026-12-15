// Per-device host presentation: a color and a badge display per host (and the local host's name
// on this device), and the sidebar's host-badge decision. HostRegistry stores it
// (docs/connected-hosts.md: "stored on this device only").
import { IDENTITY_COLOR_NAMES } from "../model/identity-colors";

/** The identity palette's names (the UI maps them to colors). */
export const HOST_IDENTITY_COLOR_NAMES = IDENTITY_COLOR_NAMES;
export type HostIdentityColorName = (typeof HOST_IDENTITY_COLOR_NAMES)[number];

export type HostColor = "none" | HostIdentityColorName;
export const HOST_COLORS: readonly HostColor[] = ["none", ...HOST_IDENTITY_COLOR_NAMES];

export type HostBadgeDisplay = "name" | "icon" | "hidden";
export const HOST_BADGE_DISPLAYS: readonly HostBadgeDisplay[] = ["name", "icon", "hidden"];

/** Labels as the app's host settings show them: "Default", then each palette name title-cased. */
export const HOST_COLOR_LABELS = Object.fromEntries(
  HOST_COLORS.map((color) => [color, color === "none" ? "Default" : color[0]!.toUpperCase() + color.slice(1)]),
) as Record<HostColor, string>;
export const HOST_BADGE_DISPLAY_LABELS: Record<HostBadgeDisplay, string> = {
  name: "Name",
  icon: "Icon only",
  hidden: "Hidden",
};

/**
 * Per-device host presentation. `badgeDisplay` is null while the user has not chosen, because
 * the default differs by host (local hides, remote shows).
 */
export interface HostAppearance {
  color: HostColor;
  badgeDisplay: HostBadgeDisplay | null;
}

export function defaultHostAppearance(): HostAppearance {
  return { color: "none", badgeDisplay: null };
}

/** A stored appearance, or null when it is not one (unknown values fall back to the defaults). */
export function parseHostAppearance(value: unknown): HostAppearance | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  return {
    color: HOST_COLORS.includes(record.color as HostColor) ? (record.color as HostColor) : "none",
    badgeDisplay: HOST_BADGE_DISPLAYS.includes(record.badgeDisplay as HostBadgeDisplay)
      ? (record.badgeDisplay as HostBadgeDisplay)
      : null,
  };
}

export function resolveHostBadgeDisplay(input: {
  appearance: HostAppearance;
  isLocalHost: boolean;
  localHostResolutionPending?: boolean;
}): HostBadgeDisplay | null {
  if (input.appearance.badgeDisplay) return input.appearance.badgeDisplay;
  if (input.localHostResolutionPending) return null;
  return input.isLocalHost ? "hidden" : "name";
}

export interface HostBadgeModel {
  /** The host id (the app keys by serverId). */
  hostId: string;
  label: string;
  color: HostColor;
  showLabel: boolean;
}

/**
 * The sidebar's whole host-badge decision, resolved once per host list. Rows look their badge up
 * by host id and render whatever they find; a host that should show no badge is absent. `enabled`
 * is the caller's own "off" (a surface with its own reason to hide badges passes false).
 */
export function selectHostBadges(input: {
  hosts: readonly { id: string; label: string; appearance?: HostAppearance }[];
  isLocalHost(id: string): boolean;
  localHostResolutionPending?: boolean;
  enabled: boolean;
}): ReadonlyMap<string, HostBadgeModel> {
  const badges = new Map<string, HostBadgeModel>();
  if (!input.enabled) return badges;
  for (const host of input.hosts) {
    const appearance = host.appearance ?? defaultHostAppearance();
    const display = resolveHostBadgeDisplay({
      appearance,
      isLocalHost: input.isLocalHost(host.id),
      localHostResolutionPending: input.localHostResolutionPending,
    });
    if (display === null || display === "hidden") continue;
    badges.set(host.id, {
      hostId: host.id,
      label: host.label.trim() || host.id,
      color: appearance.color,
      showLabel: display !== "icon",
    });
  }
  return badges;
}