// The host's OpenCode Go usage (GET /api/experimental/usage/limits at the host's control folder),
// read over the existing OpenCode route tunnel: a host not signed in to an OpenCode Console workspace
// (data null), a workspace without Go (no go), or a host whose reads have all failed reads as
// hidden and shows nothing. Like OpenDesign's source (opendesign.ts), the value reads while
// a surface shows it and keeps the last reading through a failed read (a location_not_ready included).
// OpenKodo's quota uses the same source and card: oc-plugin's `openkodo.usage.get` answers its windows as Go meters.
import { cleanup, effect, untracked } from "nsh";
import type { UsageLimitsGo, UsageLimitsMeter } from "@opencode/client";
import { OpenCodeLimitsReply, OpenKodoUsageReply } from "@hoorse/protocol/app-validation";
import { pluginRpc } from "../config";
import type { UsagePreferences } from "./preferences";
import { ExtResource, HostResources, perHost, type ReadState } from "../resource";
import type { HostStore } from "../../stores/host-store";

/** One Go meter: percent used (a limited meter is spent in full), resetting at resetsAt (epoch ms UTC). */
export type OpenCodeMeter = UsageLimitsMeter;

/** The Go windows this app shows: the rolling 5-hour meter and the weekly one (the strip's default when no window is pinned). */
export type OpenCodeGoUsage = Pick<UsageLimitsGo, "rolling" | "weekly"> & Partial<Pick<UsageLimitsGo, "monthly">>;

/**
 * What the host said about its OpenCode Go usage. hidden covers no workspace and no Go:
 * nothing is shown in each case, and never an empty card. A malformed reply is a failed read.
 */
export type OpenCodeUsage = { kind: "hidden" } | { kind: "go"; go: OpenCodeGoUsage };

/**
 * Parses one usage.limits reply (throws on a malformed body: a failed read keeps the last reading). The
 * reply is data of GET /api/experimental/usage/limits, null when not signed in to an OpenCode Console
 * workspace; extra keys and unused fields are tolerated.
 */
export function parseOpenCodeUsage(reply: unknown): OpenCodeUsage {
  const parsed = OpenCodeLimitsReply.assert(reply);
  if (parsed.data === null || parsed.data.go === undefined) return { kind: "hidden" };
  return { kind: "go", go: parsed.data.go };
}

/** The sources drawn as Go meters: OpenCode Go, and OpenKodo through the plugin. */
export type MeterSourceId = "opencode" | "openkodo";

/** Parses an `openkodo.usage.get` reply: a null quota is a host without an OpenKodo key. */
export function parseOpenKodoUsage(reply: unknown): OpenCodeUsage {
  const { quota } = OpenKodoUsageReply.assert(reply);
  return quota === null ? { kind: "hidden" } : { kind: "go", go: quota };
}

type Read = (host: HostStore, dir: string, signal: AbortSignal, refresh: boolean) => Promise<OpenCodeUsage>;
const readOpenCode: Read = async (host, dir, signal, refresh) =>
  parseOpenCodeUsage(await host.api.native("GET", "/api/experimental/usage/limits", { dir, signal, refresh }));
// The plugin keeps OpenKodo's reading for a minute, so a card's Refresh asks it the same way.
const readOpenKodo: Read = async (host, _dir, signal) =>
  parseOpenKodoUsage(await pluginRpc<unknown>(host.api, "openkodo.usage.get", {}, { signal }));

/** A host's Go-meter usage (a read with a retained value, as OpenDesign's): OpenCode Go by default. */
export class OpenCodeSource {
  readonly resource: ExtResource<OpenCodeUsage>;
  private readonly bound: HostResources;
  private manual = false;

  constructor(readonly host: HostStore, name = "OpenCode usage", read: Read = readOpenCode) {
    this.resource = new ExtResource(name, async (signal) => {
      if (!host.connected()) throw Object.assign(new Error("Host is not connected"), { code: "not_connected" });
      const dir = host.controlFolder();
      if (dir === null) {
        throw Object.assign(new Error("OpenCode usage location is not ready"), { code: "location_not_ready" });
      }
      const refresh = this.manual;
      this.manual = false;
      return read(host, dir, signal, refresh);
    });
    this.bound = new HostResources(host, [this.resource]);
  }

  /** The read state (tracked). */
  readonly state = (): ReadState<OpenCodeUsage> => this.resource.state();
  /** Reads again; the last value stays until the read answers. A card's Refresh is `manual`: the daemon accepts a stored reading under a minute old. */
  refresh(manual = false): Promise<void> {
    this.manual ||= manual;
    return this.resource.refresh();
  }
  /** Keeps the value following the host's connection and event stream (as OpenDesign's source does). */
  retain(): () => void {
    const release = this.bound.retain();
    // effect() inside cleanup() below is tied to this retain's owner (stopped by the release).
    let stopped = false;
    const stopWatch = () => { stopped = true; };
    cleanup(stopWatch);
    // resource.retain() above already started a read; read again only when the control folder becomes
    // known (or changes), so one retain reads once.
    let was = untracked(() => this.host.controlFolder());
    effect(() => {
      if (stopped) return;
      const folder = this.host.controlFolder();
      const before = was;
      was = folder;
      if (folder !== null && folder !== before) untracked(() => void this.refresh());
    });
    return release;
  }
}

/** The host's shared sources (one each per host, as OpenDesign's). */
export const openCodeUsage = perHost((host: HostStore) => new OpenCodeSource(host));
export const openKodoUsage = perHost((host: HostStore) => new OpenCodeSource(host, "OpenKodo usage", readOpenKodo));

/** A Go window's pin id: the rolling window is "5h", the weekly "7d", as OpenDesign's. */
export type OpenCodeWindowId = "5h" | "7d";

/** The source's pinned window id, else the weekly window. */
export function openCodePinnedWindowId(preferences: UsagePreferences, sourceId: MeterSourceId = "opencode"): OpenCodeWindowId {
  const pinned = preferences.pins?.find((pin) => pin.sourceId === sourceId)?.windowId;
  return pinned === "5h" ? "5h" : "7d";
}

/** Percent used: a limited meter is spent in full; otherwise percent clamped to 0-100. */
export function openCodeMeterUsed(meter: OpenCodeMeter): number {
  return meter.limited ? 100 : Math.min(100, Math.max(0, meter.percent));
}

/** The shown percent: what has been used, or what is left, per the preference. */
export function openCodeShownPercent(meter: OpenCodeMeter, displayAs: UsagePreferences["displayAs"]): number {
  const used = openCodeMeterUsed(meter);
  return displayAs === "remaining" ? 100 - used : used;
}

/** The window the strip shows: the pinned window's meter (weekly by default). */
export function pinnedOpenCodeWindow(
  go: OpenCodeGoUsage,
  preferences: UsagePreferences,
  sourceId: MeterSourceId = "opencode",
): { meter: OpenCodeMeter; id: OpenCodeWindowId } {
  const id = openCodePinnedWindowId(preferences, sourceId);
  return { meter: id === "7d" ? go.weekly : go.rolling, id };
}

/** A window's label, as OpenDesign's windows: "5-hour" and "Weekly". */
export function openCodeWindowLabel(id: OpenCodeWindowId): string {
  return id === "7d" ? "Weekly" : "5-hour";
}
