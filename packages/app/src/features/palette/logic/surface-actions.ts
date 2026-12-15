// Destinations are NSH routes; SETTINGS_NAVIGATION / HOST_NAVIGATION are the shell's settings page registry
// (`settingsPages`), whose icons are already ui Icon names (surface-icons.ts mapped).
import type { IconName } from "../../../ui";
import type { Route, SettingsPage } from "../../../app";

export interface SurfaceHost {
  serverId: string;
  label: string;
}
export interface SurfaceProject {
  serverId: string;
  projectId: string;
}
export interface SurfaceActionContext {
  navigate(route: Route): void;
  openUsage(): void;
  openHosts(): void;
  openProject(project: SurfaceProject): void;
}
interface SurfaceActionBase {
  id: string;
  title: string;
  icon: IconName;
  keywords: readonly string[];
  visibility: "always" | "query";
  group?: "actions";
}

export type SurfaceAction = SurfaceActionBase &
  (
    | {
        scope: "global";
        /** The source's `isSettingsNavigationAvailable`: every page applies on macOS desktop. */
        available?(): boolean;
        run(context: SurfaceActionContext): void;
      }
    | {
        scope: "host";
        eligible?(host: SurfaceHost): boolean;
        run(context: SurfaceActionContext, serverId: string): void;
      }
    | { scope: "folder"; run(context: SurfaceActionContext, project: SurfaceProject): void }
  );

/** surface-icons.ts, as ui Icon names. */
export const SURFACE_ICONS = {
  Home: "house",
  History: "rotate-ccw-clock",
  CalendarClock: "calendar-clock",
  Settings: "settings",
  Gauge: "gauge",
  Server: "server",
  FolderGit2: "folder-git-2",
} as const satisfies Record<string, IconName>;

const GLOBAL_SURFACE_ACTIONS = {
  home: {
    id: "home",
    title: "Home",
    icon: SURFACE_ICONS.Home,
    keywords: ["home", "start", "project"],
    visibility: "query",
    scope: "global",
    run: ({ navigate }) => navigate({ kind: "open-project" }),
  },
  history: {
    id: "history",
    title: "History",
    icon: SURFACE_ICONS.History,
    keywords: ["history", "sessions", "recent"],
    visibility: "always",
    scope: "global",
    run: ({ navigate }) => navigate({ kind: "history" }),
  },
  settings: {
    id: "settings",
    title: "Settings",
    icon: SURFACE_ICONS.Settings,
    keywords: ["settings", "preferences", "config", "configuration"],
    visibility: "always",
    scope: "global",
    run: ({ navigate }) => navigate({ kind: "settings", page: "hosts" }),
  },
  usage: {
    id: "usage",
    title: "Usage",
    icon: SURFACE_ICONS.Gauge,
    keywords: ["usage", "limits", "quota"],
    visibility: "query",
    scope: "global",
    run: ({ openUsage }) => openUsage(),
  },
  hosts: {
    id: "hosts",
    title: "Hosts",
    icon: SURFACE_ICONS.Server,
    keywords: ["hosts", "machines", "connections"],
    visibility: "query",
    scope: "global",
    run: ({ openHosts }) => openHosts(),
  },
} satisfies Record<string, SurfaceAction & { scope: "global" }>;

/**
 * CORE_SURFACE_ACTIONS over the shell's settings pages. `usageAvailable` drops Usage while no
 * feature registers `usage.open` (the source always has its sidebar's modal).
 */
export function coreSurfaceActions(input: {
  devicePages: readonly SettingsPage[];
  hostPages: readonly SettingsPage[];
  usageAvailable?: boolean;
}): readonly SurfaceAction[] {
  return [
    GLOBAL_SURFACE_ACTIONS.home,
    GLOBAL_SURFACE_ACTIONS.history,
    {
      id: "automations",
      title: "Automations",
      icon: SURFACE_ICONS.CalendarClock,
      keywords: ["schedule", "scheduled", "recurring"],
      visibility: "always",
      scope: "global",
      group: "actions",
      run: ({ navigate }) => navigate({ kind: "automations" }),
    },
    GLOBAL_SURFACE_ACTIONS.settings,
    ...(input.usageAvailable ? [GLOBAL_SURFACE_ACTIONS.usage] : []),
    GLOBAL_SURFACE_ACTIONS.hosts,
    ...input.devicePages.map(
      (item): SurfaceAction => ({
        id: `settings:${item.id}`,
        title: item.label,
        icon: item.icon,
        keywords: ["settings", "preferences", item.id, ...item.keywords],
        visibility: "query",
        scope: "global",
        run: ({ navigate }) => navigate({ kind: "settings", page: item.id }),
      }),
    ),
    ...input.hostPages.map(
      (item): SurfaceAction => ({
        id: `host:${item.id}`,
        title: item.label,
        icon: item.icon,
        keywords: ["settings", "host", item.id],
        visibility: item.id === "mcp" ? "always" : "query",
        scope: "host",
        run: ({ navigate }, serverId) => navigate({ kind: "settings", page: item.id, hostId: serverId }),
      }),
    ),
    {
      id: "project:settings",
      title: "Project settings",
      icon: SURFACE_ICONS.FolderGit2,
      keywords: ["project", "settings", "configuration"],
      visibility: "query",
      scope: "folder",
      run: ({ openProject }, project) => openProject(project),
    },
  ];
}

export type SurfaceHostResolution =
  | { kind: "unavailable" }
  | { kind: "direct"; host: SurfaceHost }
  | { kind: "choice"; hosts: readonly SurfaceHost[]; preferredServerId: string };

/** Connectivity is deliberately absent: an explicit offline host still owns the destination. */
export function resolveSurfaceHost(input: {
  hosts: readonly SurfaceHost[];
  activeServerId: string | null;
  eligible?: (host: SurfaceHost) => boolean;
}): SurfaceHostResolution {
  const hosts = input.hosts.filter(input.eligible ?? (() => true));
  const active = hosts.find((host) => host.serverId === input.activeServerId);
  if (active) return { kind: "direct", host: active };
  if (hosts.length === 0) return { kind: "unavailable" };
  if (hosts.length === 1) return { kind: "direct", host: hosts[0]! };
  return { kind: "choice", hosts, preferredServerId: hosts[0]!.serverId };
}
