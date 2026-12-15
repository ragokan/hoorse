// The host's OpenDesign quota: the daemon reads the
// account API itself over `usage.opendesign.get` and sends only credits and reset times, so nothing
// here reads `~/.amr/config.json` or calls amr-api. The value reads
// while a surface shows it (`retainWhileAppDataActive`) and keeps the last reading through a failed read.
import type { OpenDesignQuota, OpenDesignWindow } from "@hoorse/protocol/opendesign";
import type { UsagePreferences } from "./preferences";
import { extDaemon } from "../daemon";
import { ExtResource, HostResources, perHost, type ReadState } from "../resource";
import type { HostStore } from "../../stores/host-store";

/**
 * What the daemon said about this host's OpenDesign account. `hidden` covers a host without an account
 * and an account whose every read has failed (the daemon answers null until one reading has succeeded):
 * nothing is shown in each case, and never an empty card.
 */
export type OpenDesignUsage = { kind: "hidden" } | { kind: "quota"; quota: OpenDesignQuota };

function usageOf(reply: Awaited<ReturnType<ReturnType<typeof extDaemon>["getOpenDesignUsage"]>>): OpenDesignUsage {
  if (reply.quota === null) return { kind: "hidden" };
  return { kind: "quota", quota: reply.quota };
}

/** The host's OpenDesign quota: a read with a retained value. */
export class OpenDesignSource {
  readonly resource: ExtResource<OpenDesignUsage>;
  private readonly bound: HostResources;
  private manual = false;

  constructor(readonly host: HostStore) {
    this.resource = new ExtResource("OpenDesign quota", async () => {
      if (!host.connected()) throw Object.assign(new Error("Host is not connected"), { code: "not_connected" });
      const refresh = this.manual;
      this.manual = false;
      return usageOf(await extDaemon(host).getOpenDesignUsage({ refresh }));
    });
    this.bound = new HostResources(host, [this.resource]);
  }

  /** The read state (tracked). */
  readonly state = (): ReadState<OpenDesignUsage> => this.resource.state();
  /** Reads again; the last value stays until the read answers. A card's Refresh is `manual`: the daemon accepts a stored quota under a minute old. */
  refresh(manual = false): Promise<void> {
    this.manual ||= manual;
    return this.resource.refresh();
  }
  /** Keeps the value following the host's connection and event stream, until the last consumer leaves. */
  retain(): () => void {
    return this.bound.retain();
  }
}

/** The host's shared source (one per host). */
export const openDesignUsage = perHost((host: HostStore) => new OpenDesignSource(host));

/** A quota window's pin id, by its duration: the 5-hour window is "5h", the weekly (7-day) "7d", as Claude's. */
export type OpenDesignWindowId = "5h" | "7d";

export function openDesignWindowId(durationSeconds: number): OpenDesignWindowId | null {
  if (durationSeconds === 18000) return "5h";
  if (durationSeconds === 604800) return "7d";
  return null;
}

/** The pinned OpenDesign window id, else the weekly window. */
export function openDesignPinnedWindowId(preferences: UsagePreferences): OpenDesignWindowId {
  const pinned = preferences.pins?.find((pin) => pin.sourceId === "opendesign")?.windowId;
  return pinned === "5h" ? "5h" : "7d";
}

/**
 * The window the sidebar strip shows: the pinned id's window, else
 * the first window the host reported. `id` is that window's pin id, or null for a window with no pin
 * shape; nothing shows only when the quota has no windows at all.
 */
export function pinnedOpenDesignWindow(
  quota: OpenDesignQuota,
  preferences: UsagePreferences,
): { window: OpenDesignWindow; id: OpenDesignWindowId | null } | null {
  const pinId = openDesignPinnedWindowId(preferences);
  const window = quota.windows.find((candidate) => openDesignWindowId(candidate.durationSeconds) === pinId) ?? quota.windows[0];
  return window ? { window, id: openDesignWindowId(window.durationSeconds) } : null;
}
