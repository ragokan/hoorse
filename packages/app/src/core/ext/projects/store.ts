// Settings → Projects: the projects a host lists (minus the control folder and hidden ones),
// Remove (hide), restore (unhide), rename and icon changes verified by re-reading. Add project
// does not clone, so neither does this store.
import { signal, type Accessor } from "nsh";
import { findProjectByID, foldWorktreeProjects, hasProjectID } from "../../client/opencode/project-worktrees";
import type { OpenCodeApi } from "../../api";
import type { Core } from "../../core";
import { chooseProject, projectColorKey, projectName, projectOptions, stampProjectColor } from "../../model/projects";
import type { HostIdentityColorName } from "../../hosts/appearance";
import type { HostStore } from "../../stores/host-store";
import type { CatalogProject, Project } from "../../types";
import { pluginRpc } from "../config";
import { perHost } from "../resource";
import type { ProjectEditSubmission, ProjectIconIntent } from "./editor-model";

export type ProjectClearField = "name" | "override" | "color";
type PresentationUpdate = { name?: string; icon?: { url?: string; override?: string; color?: string } };
type ProjectTarget = Pick<Project, "id" | "canonical">;
interface FolderTarget {
  projectID: string;
  directory: string;
}
export interface HiddenProjects {
  projectIDs: string[];
  rev: number;
}

const PROJECT_CONFLICT = "Changed elsewhere — review and save again";

export class ProjectClearError extends Error {
  constructor(
    readonly fields: readonly ProjectClearField[],
    verified: boolean,
  ) {
    const labels = fields.map((field) => (field === "override" ? "icon" : field)).join(", ");
    super(verified ? `Not fully cleared: ${labels}.` : `Could not verify the clear: ${labels}.`);
    this.name = "ProjectClearError";
  }
}

/** A failure under one form field (project-edit-sheet.tsx ProjectEditStepError). */
export class ProjectEditStepError extends Error {
  constructor(
    readonly scope: "name" | "icon",
    message: string,
  ) {
    super(message);
    this.name = "ProjectEditStepError";
  }
}

function hasValue(row: Project, field: ProjectClearField) {
  return Boolean(field === "name" ? row.name : (row.icon as Record<string, string | undefined> | undefined)?.[field]);
}

function clearInput(fields: readonly ProjectClearField[]): PresentationUpdate {
  const icon = Object.fromEntries(fields.filter((field) => field !== "name").map((field) => [field, ""]));
  return { ...(fields.includes("name") ? { name: "" } : {}), ...(Object.keys(icon).length ? { icon } : {}) };
}

function matchesPresentation(project: CatalogProject, input: PresentationUpdate) {
  if (input.name !== undefined && input.name !== project.name) return false;
  return (["url", "override", "color"] as const).every((field) => {
    const value = input.icon?.[field];
    if (value === undefined) return true;
    const actual = (project.icon as Record<string, string | undefined> | undefined)?.[field];
    // An empty icon field asks OpenCode to clear it; a cleared row reads it as absent.
    if (value === "") return actual === undefined || actual === "";
    return value === actual;
  });
}

function projectAtFolder(projects: readonly CatalogProject[], directory: string) {
  return projects.find((project) => project.id !== "global" && project.canonical === directory);
}

/** Writes and verification need the admitted list, without a native fallback (read.ts). */
export async function readProjectMutationCatalog(api: OpenCodeApi) {
  const rows = (await pluginRpc<Project[]>(api, "projects.list", null)).map((row) => ({
    ...row,
    sandboxes: row.sandboxes ?? [],
  })) as CatalogProject[];
  const projects = await foldWorktreeProjects(
    rows,
    (projectID) => api.listWorktrees(projectID),
    undefined,
    chooseProject,
  );
  return { rows, projects };
}

/** The Projects page of a host: the visible list and its commands. */
export class HostProjects {
  private readonly hiddenSignal = signal<HiddenProjects | null>(null);

  constructor(readonly host: HostStore) {}

  private api() {
    if (!this.host.connected()) throw new Error("Host is disconnected.");
    return this.host.api;
  }

  /** Hidden project ids: this page's last read or reply, else the host's sync (tracked). */
  readonly hiddenProjectIDs: Accessor<readonly string[]> = () =>
    this.hiddenSignal()?.projectIDs ?? this.host.hiddenProjectIDs();

  /** The projects the page lists: not the control folder, not hidden (tracked). */
  readonly visible = () => {
    const controlFolder = this.host.controlFolder();
    // Until the control folder is known, nothing can be told apart from it (the app waits too).
    return controlFolder === null ? [] : projectOptions(this.host.projects(), controlFolder, this.hiddenProjectIDs());
  };

  /** Re-reads the hidden list (`projects.hidden.list`). */
  async refreshHidden(): Promise<HiddenProjects> {
    const hidden = await pluginRpc<HiddenProjects>(this.api(), "projects.hidden.list", null);
    this.hiddenSignal.set(hidden);
    return hidden;
  }

  private async listedFamily(target: ProjectTarget) {
    const { projects, rows } = await readProjectMutationCatalog(this.api());
    const project =
      target.id === "global" || !target.canonical
        ? findProjectByID(projects, target.id)
        : projectAtFolder(projects, target.canonical);
    return project && { project, rows: rows.filter((row) => hasProjectID(project, row.id)) };
  }

  private async hiddenInFolder(folder: FolderTarget, hiddenIDs?: string[]) {
    const { projects } = await readProjectMutationCatalog(this.api());
    const project = findProjectByID(projects, folder.projectID) ?? projectAtFolder(projects, folder.directory);
    const hidden = hiddenIDs ?? (await this.refreshHidden()).projectIDs;
    return project ? hidden.filter((id) => hasProjectID(project, id)) : [];
  }

  private updateProject(projectID: string, input: PresentationUpdate) {
    return pluginRpc<{ id: string }>(this.api(), "projects.update", { ...input, projectID });
  }

  /** Sets a name or icon and verifies the listed family shows it. */
  async set(target: ProjectTarget, input: PresentationUpdate) {
    const before = await this.listedFamily(target);
    if (!before) throw new Error(PROJECT_CONFLICT);
    await this.updateProject(before.project.id, input);
    const after = await this.listedFamily(target);
    // A mismatch can be a later confirmed edit. Leave the draft for an explicit Save.
    if (!after || !matchesPresentation(after.project, input)) throw new Error(PROJECT_CONFLICT);
  }

  /** Clears fields on every row of the family, then verifies; throws ProjectClearError. */
  async clear(target: ProjectTarget, fields: readonly ProjectClearField[], retry = false) {
    const readClearFamily = async () => {
      try {
        const family = await this.listedFamily(target);
        if (family) return family;
      } catch {
        // Neither an unavailable catalog nor a missing display row proves a clear.
      }
      throw new ProjectClearError(fields, false);
    };
    const { rows, project } = await readClearFamily();
    // Finish siblings before sending the representative PATCH. Verify native state rather than
    // individual replies: a refused write may already be unnecessary, or its reply may be lost.
    rows.sort((a, b) => Number(a.id === project.id) - Number(b.id === project.id));
    for (const row of rows) {
      const selected = retry ? fields.filter((field) => hasValue(row, field)) : fields;
      if (!selected.length) continue;
      try {
        await this.updateProject(row.id, clearInput(selected));
      } catch {
        // Check every row below, including requests that did not acknowledge the write.
      }
    }
    const { rows: listed } = await readClearFamily();
    const remaining = fields.filter((field) => listed.some((row) => hasValue(row, field)));
    if (remaining.length) throw new ProjectClearError(remaining, true);
  }

  /** Clears a picked image override on folded siblings only; the representative clears it in its own set PATCH. */
  async clearSiblingOverrides(target: ProjectTarget) {
    const readFamily = async () => {
      const family = await this.listedFamily(target);
      if (!family) throw new Error(PROJECT_CONFLICT);
      return family;
    };
    const { rows, project } = await readFamily();
    const siblings = rows.filter((row) => row.id !== project.id && hasValue(row, "override"));
    if (!siblings.length) return;
    for (const row of siblings) {
      try {
        await this.updateProject(row.id, clearInput(["override"]));
      } catch {
        // Check every row below, including requests that did not acknowledge the write.
      }
    }
    const { rows: listed } = await readFamily();
    if (listed.some((row) => row.id !== project.id && hasValue(row, "override"))) throw new ProjectClearError(["override"], true);
  }

  /** Remove from Hoorse (`projects.hide`): files, sessions and worktrees stay. Confirm first. */
  async hide(projectID: string): Promise<HiddenProjects> {
    const hidden = await pluginRpc<HiddenProjects>(this.api(), "projects.hide", { projectID, hidden: true });
    this.hiddenSignal.set(hidden);
    return hidden;
  }

  /** Restores a folder's hidden projects (opening it again); verifies none stay hidden. */
  async unhide(folder: FolderTarget) {
    // Opening a folder needs no write catalog when there are no flags to restore.
    const hiddenIDs = (await this.refreshHidden()).projectIDs;
    if (!hiddenIDs.length) return;
    const hidden = await this.hiddenInFolder(folder, hiddenIDs);
    if (!hidden.length) return;
    for (const projectID of hidden) {
      try {
        this.hiddenSignal.set(await pluginRpc<HiddenProjects>(this.api(), "projects.hide", { projectID, hidden: false }));
      } catch {
        // A lost reply is not a failure if the flag is already gone. Check below.
      }
    }
    if ((await this.hiddenInFolder(folder)).length) throw new Error("Project is still hidden. Try opening it again to restore it.");
  }

  /**
   * Applies an edit form's submission (submitProjectEdit): clears first, then sets. A picked or
   * URL icon goes through `acquireIcon` (the app validates the image and imports a URL; both
   * need Buffer/fetch helpers this layer does not port), which returns the `override` data URI.
   */
  async submitEdit(
    project: CatalogProject,
    submission: ProjectEditSubmission,
    options: {
      retry?: ProjectClearError;
      acquireIcon?: (intent: Exclude<ProjectIconIntent, { type: "automatic" }>) => Promise<{ override: string }>;
    } = {},
  ): Promise<void> {
    const { rename, icon } = submission;
    const step = async <T>(scope: "name" | "icon", run: () => Promise<T>) => {
      try {
        return await run();
      } catch (error) {
        if (error instanceof ProjectClearError) throw error;
        throw new ProjectEditStepError(scope, error instanceof Error ? error.message : String(error));
      }
    };
    const acquired =
      icon && icon.type !== "automatic"
        ? await step("icon", () => {
            if (!options.acquireIcon) throw new Error("Choosing an icon is not available here.");
            return options.acquireIcon(icon);
          })
        : null;
    const clears = options.retry?.fields ?? [
      ...(rename?.name === "" ? ["name" as const] : []),
      ...(icon?.type === "automatic" ? ["override" as const] : []),
    ];
    if (clears.length) await this.clear(project, clears, !!options.retry);
    if (rename?.name || acquired) {
      await step(rename?.name ? "name" : "icon", () =>
        this.set(project, { ...(rename?.name ? rename : {}), ...(acquired ? { icon: acquired } : {}) }),
      );
    }
  }
}

/** One host's outcome for a presentation write: which of its projects of that name were written or refused. */
export interface ProjectWriteHostResult {
  hostId: string;
  /** The host's display name, for a partial-write toast. */
  label: string;
  /** Project ids written and verified on this host. */
  written: string[];
  /** Project ids this host refused or could not verify. */
  failed: string[];
  /** Connected, but its project list never loaded within the wait: not saved. */
  notLoaded?: boolean;
}

/** A presentation write's result per eligible host and per project. */
export interface ProjectPresentationWriteResult {
  /** Connected hosts that list at least one project of that name, in the app's host order. */
  hosts: ProjectWriteHostResult[];
}

/** How long a pick waits for a connected host's project list to load before naming it unsaved. */
export const PROJECT_HOST_LIST_WAIT_MS = 5000;
const HOST_LIST_POLL_MS = 25;

/** Writes one presentation change to every same-named project on every connected host, tracking each outcome. */
async function writeSameNamed(
  core: Pick<Core, "hosts">,
  name: string,
  write: (projects: HostProjects, project: CatalogProject) => Promise<void>,
): Promise<ProjectPresentationWriteResult> {
  const key = projectColorKey(name);
  const outcomes = await Promise.all(
    core.hosts().map(async (host): Promise<ProjectWriteHostResult | null> => {
      if (!host.connected()) return null;
      const deadline = Date.now() + PROJECT_HOST_LIST_WAIT_MS;
      while (host.connected() && host.foldersLoading() && Date.now() < deadline) {
        await new Promise<void>((resolve) => setTimeout(resolve, HOST_LIST_POLL_MS));
      }
      if (!host.connected()) return null;
      if (host.foldersLoading()) {
        return { hostId: host.id, label: host.name(), written: [], failed: [], notLoaded: true };
      }
      const control = host.controlFolder();
      const projects = host
        .projects()
        .filter((project) => project.canonical !== control && projectColorKey(projectName(project)) === key);
      if (!projects.length) return null;
      const outcome: ProjectWriteHostResult = { hostId: host.id, label: host.name(), written: [], failed: [] };
      const projectsStore = hostProjects(host);
      for (const project of projects) {
        try {
          await write(projectsStore, project);
          outcome.written.push(project.id);
        } catch {
          // Keep going: one refused project must not hide the other projects' or hosts' results.
          outcome.failed.push(project.id);
        }
      }
      return outcome;
    }),
  );
  return { hosts: outcomes.filter((outcome): outcome is ProjectWriteHostResult => outcome !== null) };
}

/**
 * Sets a project's colour on every connected host that lists a project of the same name: `color` is a host
 * palette name, or null for Default (clears `project.icon.color`). A colour pick clears a picked image
 * (`project.icon.override`) on every member of the project family first, then sets and verifies the colour:
 * a colour beats an image in OpenCode's own precedence. Default clears both fields.
 */
export async function setProjectColor(
  core: Pick<Core, "hosts">,
  name: string,
  color: HostIdentityColorName | null,
): Promise<ProjectPresentationWriteResult> {
  const ms = Date.now();
  const value = color === null ? stampProjectColor("default", ms) : stampProjectColor(color, ms);
  return writeSameNamed(core, name, async (projects, project) => {
    await projects.clearSiblingOverrides(project);
    // The representative's own PATCH carries the stamp and clears any override in the same update.
    await projects.set(project, { icon: { color: value, override: "" } });
  });
}

/** Sets a picked image (`project.icon.override`, a data URI) on every same-named project, best effort per project. */
export async function setProjectImage(
  core: Pick<Core, "hosts">,
  name: string,
  override: string,
): Promise<ProjectPresentationWriteResult> {
  const ms = Date.now();
  return writeSameNamed(core, name, (projects, project) =>
    projects.set(project, { icon: { override, color: stampProjectColor("image", ms) } }),
  );
}

/** The shared Projects page state of a host. */
export const hostProjects = perHost((host: HostStore) => new HostProjects(host));
