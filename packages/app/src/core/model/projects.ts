// Projects and folders.
import { compareText } from "../collate";
import { hasProjectID, worktreeOwner } from "../client/opencode/project-worktrees";
import { HOST_IDENTITY_COLOR_NAMES, type HostIdentityColorName } from "../hosts/appearance";

/** The project a worktree folder belongs to (shared project-worktrees.ts), re-exported for screens. */
export { worktreeOwner };
import type { CatalogProject, Project, SessionInfo } from "../types";
import type { SessionNode } from "./tree";

/** Among projects for the same folder, the one the app shows (git first, then most active). */
export function chooseProject(entries: readonly CatalogProject[]): CatalogProject {
  const representative = [...entries].sort(
    (a, b) =>
      Number(b.vcs === "git") - Number(a.vcs === "git") ||
      b.time.active - a.time.active ||
      b.time.updated - a.time.updated ||
      compareText(a.id, b.id),
  )[0]!;
  const alternatives = entries
    .filter((entry) => entry !== representative)
    .sort((a, b) => b.time.updated - a.time.updated || b.time.active - a.time.active || compareText(a.id, b.id));
  const name = representative.name || alternatives.find((row) => row.name)?.name;
  const override = representative.icon?.override || alternatives.find((row) => row.icon?.override)?.icon?.override;
  const color = representative.icon?.color || alternatives.find((row) => row.icon?.color)?.icon?.color;
  const url = representative.icon?.url || alternatives.find((row) => row.icon?.url)?.icon?.url;
  const icon = override || color || url ? { ...representative.icon, override, color, url } : representative.icon;
  return { ...representative, name, icon };
}

/** Enrich only automatic icons for still-listed IDs and paths. Native rows own user fields. */
export function retainProjectIcons(projects: CatalogProject[], metadata: readonly Project[]) {
  const byID = new Map(metadata.map((project) => [project.id, project]));
  return projects.map((project) => {
    if (project.icon?.url) return project;
    for (const id of [project.id, ...(project.previousProjectIDs ?? [])]) {
      const source = byID.get(id);
      if (source?.icon?.url && source.canonical === project.canonical)
        return { ...project, icon: { ...project.icon, url: source.icon.url } };
    }
    return project;
  });
}

export function folderName(directory: string) {
  return (
    directory
      .replace(/[\\/]+$/, "")
      .split(/[\\/]/)
      .at(-1) || directory
  );
}

export function projectName(project: Pick<Project, "name" | "canonical">) {
  return project.name || folderName(project.canonical);
}

type ListedProject = Pick<Project, "id" | "canonical" | "name"> & {
  sandboxes?: string[];
  previousProjectIDs?: readonly string[];
  temporary?: boolean;
};

/**
 * Whether Hoorse's project lists leave a project out: the host marked it throwaway (`temporary`, decided
 * on the host from its temp roots) or its id is in the host's hidden set (`projects.hide`). Its sessions
 * stay in History and search, and opening one works.
 */
export function projectHidden(
  project: Pick<ListedProject, "id" | "previousProjectIDs" | "temporary">,
  hidden: readonly string[] = [],
): boolean {
  return (
    project.temporary === true ||
    hidden.some((id) => hasProjectID({ id: project.id, previousProjectIDs: project.previousProjectIDs }, id))
  );
}

/** A host's projects but the control folder's, sorted by name: hidden ones included. */
export function listedProjects<T extends ListedProject>(projects: readonly T[], controlFolder: string) {
  return projects
    .filter((project) => project.canonical !== controlFolder)
    .map((project) =>
      project.sandboxes?.includes(controlFolder)
        ? Object.assign({}, project, { sandboxes: project.sandboxes.filter((directory) => directory !== controlFolder) })
        : project,
    )
    .sort((a, b) => compareText(projectName(a), projectName(b), { numeric: true, sensitivity: "base" }));
}

/** The projects a picker offers: `listedProjects` less the hidden and throwaway ones. */
export function projectOptions<T extends ListedProject>(projects: readonly T[], controlFolder: string, hidden: readonly string[] = []) {
  return listedProjects(projects, controlFolder).filter((project) => !projectHidden(project, hidden));
}

// ---- Project colour ------------------------------------------------------------------------

/**
 * OpenCode's own project avatar colours (`AVATAR_COLOR_KEYS` in OpenCode's app: pink, mint,
 * orange, purple, cyan, lime) that the host palette does not already name. Hoorse stores host palette names in
 * `project.icon.color`; OpenCode's server keeps the value as an opaque string (`Project.Icon.color`), and its own
 * UI falls back to its neutral avatar for a name it does not know, leaving a coloured project alone.
 */
const OPENCODE_AVATAR_COLORS: Readonly<Record<string, HostIdentityColorName>> = {
  purple: "violet",
};

/**
 * A pick's stamp, carried in `project.icon.color`: `<name>@<ms>` uses the picking device's clock and the same
 * value on every host in one pick. Default is `default@<ms>`; an image pick writes the override plus
 * `image@<ms>` so the image and its stamp stay together. Stamped values are opaque to OpenCode's own UI.
 */
export function stampProjectColor(name: HostIdentityColorName | "default" | "image", ms = Date.now()): string {
  return `${name}@${ms}`;
}

const COLOR_STAMP = /^(.*)@(\d+)$/;
function splitColorStamp(value: string): { name: string; stamp?: number } {
  const match = COLOR_STAMP.exec(value);
  return match ? { name: match[1]!, stamp: Number(match[2]) } : { name: value };
}

/**
 * A stored `project.icon.color` as a host palette name, or undefined for Default (absent, empty or unknown).
 * A `<name>@<ms>` pick stamp is stripped first; `default@…` and `image@…` are not colours.
 */
export function projectColorName(value: unknown): HostIdentityColorName | undefined {
  if (typeof value !== "string") return undefined;
  const { name } = splitColorStamp(value);
  if ((HOST_IDENTITY_COLOR_NAMES as readonly string[]).includes(name)) return name as HostIdentityColorName;
  return OPENCODE_AVATAR_COLORS[name];
}

/** The name a project's colour is keyed on: its display name (`projectName`), trimmed and case-folded. */
export function projectColorKey(name: string): string {
  return name.trim().toLowerCase();
}

/**
 * The key a project's Default colour derives from: the project's name alone, so the same project draws one
 * colour on every host, directory and grouping. Case and outer spaces do not matter.
 */
export function projectIdentityKey(name: string): string {
  return JSON.stringify(["project", projectColorKey(name)]);
}

type ProjectPresentationRow = Pick<Project, "canonical" | "icon" | "name" | "time">;

/** A project's picked presentation across hosts: its colour and picked image as one value. */
export interface ProjectPresentation {
  /** The picked colour of the winning row; undefined means Default (unpicked or explicitly cleared). */
  color?: HostIdentityColorName;
  /** The picked image (`icon.override`) of the winning row; null when none or cleared. */
  image: string | null;
}

const IMAGE_URI = /^(?:data:image\/|https?:\/\/)/i;
/** A stamp further ahead than this past the row's own update time is a bad clock and is ignored. */
const CLOCK_SKEW_MS = 86_400_000;

function imageUri(value: string | undefined): string | null {
  return value && IMAGE_URI.test(value) ? value : null;
}

/**
 * One competing presentation from a row, or null for a blank row (never competes). Only rows carrying an
 * explicit presentation compete: a stamped colour/tombstone/image, a legacy non-empty colour, or an image.
 * A stamped row is ordered by its stamp (`<name>@<ms>` in `icon.color`, same across hosts in one pick); an
 * unstamped legacy row falls back to `time.updated`. Unrelated edits and new blank rows therefore never
 * beat a pick, and an offline host's stale stamped row cannot win either.
 */
function presentationCandidate(project: ProjectPresentationRow): { timestamp: number; color?: HostIdentityColorName; image: string | null } | null {
  const rawColor = typeof project.icon?.color === "string" ? project.icon.color : undefined;
  const image = imageUri(project.icon?.override);
  if (rawColor) {
    const { name, stamp } = splitColorStamp(rawColor);
    if (stamp !== undefined && stamp <= project.time.updated + CLOCK_SKEW_MS) {
      if (name === "default") return { timestamp: stamp, color: undefined, image: null };
      if (name === "image") return { timestamp: stamp, color: undefined, image };
      if (image) return { timestamp: stamp, color: undefined, image };
      return { timestamp: stamp, color: projectColorName(name), image: null };
    }
    // No stamp, or a stamp too far in the future for this row's clock: treat as unstamped legacy.
    if (image) return { timestamp: project.time.updated, color: undefined, image };
    if (name === "default" || name === "image") return { timestamp: project.time.updated, color: undefined, image: null };
    return { timestamp: project.time.updated, color: projectColorName(name), image: null };
  }
  if (image) return { timestamp: project.time.updated, color: undefined, image };
  return null;
}

/**
 * One picked presentation per project name across hosts: the whole (colour + image) of the competing row with
 * the newest stamp (stamped picks carry `icon.color = "<name>@<ms>"`; legacy unstamped rows fall back to
 * `time.updated`). Ties go to the earlier host in the app's host order, then the earlier project on that host.
 * Blank rows (including same-named rows created after a pick) never compete; an explicit Default tombstone
 * (`default@<ms>`) beats an older pick.
 */
export function resolveProjectPresentations(
  hosts: readonly (readonly ProjectPresentationRow[])[],
): ReadonlyMap<string, ProjectPresentation> {
  const winners = new Map<string, { presentation: ProjectPresentation; timestamp: number }>();
  for (const projects of hosts) {
    for (const project of projects) {
      const candidate = presentationCandidate(project);
      if (!candidate) continue;
      const key = projectColorKey(projectName(project));
      const winner = winners.get(key);
      if (winner && candidate.timestamp <= winner.timestamp) continue;
      winners.set(key, {
        timestamp: candidate.timestamp,
        presentation: { color: candidate.color, image: candidate.image },
      });
    }
  }
  return new Map([...winners].map(([key, { presentation }]) => [key, presentation]));
}

/** One picked colour per project name across hosts (from the resolved whole presentation; clears/tombstones respected). */
export function resolveProjectColors(hosts: readonly (readonly ProjectPresentationRow[])[]): ReadonlyMap<string, HostIdentityColorName> {
  const colors = new Map<string, HostIdentityColorName>();
  for (const [key, presentation] of resolveProjectPresentations(hosts)) {
    if (presentation.color) colors.set(key, presentation.color);
  }
  return colors;
}

/** `resolveProjectPresentations` over each host's own project list, its control folder left out. */
export function resolveHostProjectPresentations(
  hosts: readonly { projects(): readonly CatalogProject[]; controlFolder(): string | null }[],
): ReadonlyMap<string, ProjectPresentation> {
  return resolveProjectPresentations(
    hosts.map((host) => {
      const control = host.controlFolder();
      const projects = host.projects();
      return control === null ? projects : projects.filter((project) => project.canonical !== control);
    }),
  );
}

/** `resolveProjectColors` over each host's own project list, its control folder left out. */
export function resolveHostProjectColors(
  hosts: readonly { projects(): readonly CatalogProject[]; controlFolder(): string | null }[],
): ReadonlyMap<string, HostIdentityColorName> {
  const colors = new Map<string, HostIdentityColorName>();
  for (const [key, presentation] of resolveHostProjectPresentations(hosts)) {
    if (presentation.color) colors.set(key, presentation.color);
  }
  return colors;
}

/** A project's resolved presentation from `resolveProjectPresentations` / `resolveHostProjectPresentations`. */
export function projectPresentationFor(
  project: Pick<Project, "canonical" | "name">,
  presentations: ReadonlyMap<string, ProjectPresentation>,
): ProjectPresentation | undefined {
  return presentations.get(projectColorKey(projectName(project)));
}

/**
 * The image a project's icon shows, in OpenCode's own precedence (getProjectAvatarSource): a picked image
 * (`icon.override`), else nothing while a picked colour is set, else a detected icon (`icon.url`, the repo's
 * favicon/icon found by the plugin), else null for the name-derived letter. Glyph overrides OpenCode also stores in
 * `override` are not images; the colour rules then apply.
 */
export function projectIconDataUri(project: Pick<Project, "icon">): string | null {
  const picked = imageUri(project.icon?.override);
  if (picked) return picked;
  if (projectColorName(project.icon?.color)) return null;
  return imageUri(project.icon?.url);
}

/**
 * The icon a project row shows using the cross-host resolved presentation: a picked image on the winning row,
 * else the colour (which hides any detected icon), else the row's own detected icon, else the letter.
 */
export function projectIconDataUriFor(project: Pick<Project, "icon">, presentation: ProjectPresentation | undefined): string | null {
  if (!presentation) return projectIconDataUri(project);
  if (presentation.image) return presentation.image;
  if (presentation.color) return null;
  return imageUri(project.icon?.url);
}

/** A session's display title. */
export function sessionTitle(session: Pick<SessionInfo, "title"> | undefined | null): string {
  const title = session?.title?.trim();
  return title ? title : "Untitled session";
}

export interface ProjectGroup {
  id: string;
  name: string;
  directory: string;
  nodes: SessionNode[];
}

/** Sessions grouped by project (worktrees under their owner); hidden and throwaway projects dropped. */
export function groupProjectSessions(input: {
  projects: readonly CatalogProject[];
  nodes: readonly SessionNode[];
  hidden: readonly string[];
}): ProjectGroup[] {
  const { projects, nodes, hidden } = input;
  const groups = new Map<string, ProjectGroup>();
  const ids = new Map<string, string>();
  const canonicals = new Map<string, string>();
  const hiddenIDs = new Set(hidden);
  for (const project of projects) {
    ids.set(project.id, project.id);
    if (project.temporary) hiddenIDs.add(project.id);
    if (project.id !== "global") canonicals.set(project.canonical, project.id);
    for (const id of project.previousProjectIDs ?? []) {
      ids.set(id, project.id);
      if (hiddenIDs.has(id)) hiddenIDs.add(project.id);
    }
    const name = project.name || folderName(project.canonical);
    groups.set(project.id, { id: project.id, name, directory: project.canonical, nodes: [] });
  }
  for (const node of nodes) {
    const { projectID, location } = node.session;
    const id =
      ids.get(projectID) ??
      (projectID !== "global" ? canonicals.get(location.directory) : undefined) ??
      worktreeOwner(projects, location.directory)?.id ??
      projectID;
    let group = groups.get(id);
    if (!group) {
      const directory = node.session.location.directory;
      group = { id, name: folderName(directory), directory, nodes: [] };
      groups.set(id, group);
    }
    group.nodes.push(node);
  }
  return [...groups.values()].filter((group) => !hiddenIDs.has(group.id));
}

export const sidebarProjectKey = (serverId: string, projectId: string) => JSON.stringify([serverId, projectId]);
export const sidebarProjectFolderKey = (serverId: string, directory: string) =>
  JSON.stringify([serverId, "folder", directory]);

/** The sidebar's session order inside a project: newest created first, then id (the sidebar's one sort). */
export function compareSessions(a: SessionNode, b: SessionNode): number {
  return b.session.time.created - a.session.time.created || compareText(a.session.id, b.session.id);
}

/** The sidebar's project order: name (numeric, case-insensitive), then key. */
export function compareProjects(a: { key: string; name: string }, b: { key: string; name: string }): number {
  return compareText(a.name, b.name, { numeric: true, sensitivity: "base" }) || compareText(a.key, b.key);
}
