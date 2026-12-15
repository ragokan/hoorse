import type { CommandCenterContribution } from "./contributions";
import { resolveSurfaceHost, type SurfaceAction, type SurfaceActionContext, type SurfaceHost, type SurfaceProject } from "./surface-actions";

export interface SurfaceCommandCenterSource {
  actions: readonly SurfaceAction[];
  hosts: readonly SurfaceHost[];
  activeServerId: string | null;
  project: SurfaceProject | null;
  context: SurfaceActionContext;
  section: string;
  hostSection: string;
  beforeRun(): void;
  chooseHost(input: {
    title: string;
    hosts: readonly SurfaceHost[];
    preferredServerId: string;
    onChoose(serverId: string): void;
  }): void;
}

export function buildSurfaceContributions(source: SurfaceCommandCenterSource): CommandCenterContribution[] {
  const contributions: CommandCenterContribution[] = [];
  for (const [index, action] of source.actions.entries()) {
    const hostNavigation = action.scope === "host" && action.group !== "actions";
    let run: () => void;
    let subtitle: string | undefined;
    if (action.scope === "global") {
      if (action.available && !action.available()) continue;
      run = () => action.run(source.context);
    } else if (action.scope === "host") {
      const resolution = resolveSurfaceHost({
        hosts: source.hosts,
        activeServerId: source.activeServerId,
        eligible: action.eligible,
      });
      if (resolution.kind === "unavailable") {
        if (hostNavigation) continue;
        run = source.context.openHosts;
      } else if (resolution.kind === "direct") {
        subtitle = hostNavigation ? `${resolution.host.label} · ${resolution.host.serverId}` : undefined;
        run = () => action.run(source.context, resolution.host.serverId);
      } else {
        run = () =>
          source.chooseHost({
            title: action.title,
            hosts: resolution.hosts,
            preferredServerId: resolution.preferredServerId,
            onChoose: (serverId) => action.run(source.context, serverId),
          });
      }
    } else {
      const project = source.project;
      if (!project) continue;
      run = () => action.run(source.context, project);
    }
    contributions.push({
      id: action.id,
      group: hostNavigation ? "host-navigation" : "actions",
      groupRank: hostNavigation ? 0.1 : 0,
      rank: 10 + index,
      priority: "normal",
      keywords: action.keywords,
      visibility: action.visibility,
      run: () => {
        source.beforeRun();
        run();
      },
      presentation: {
        kind: "action",
        title: action.title,
        subtitle,
        sectionTitle: hostNavigation ? source.hostSection : source.section,
        icon: { name: action.icon },
      },
    });
  }
  return contributions;
}
