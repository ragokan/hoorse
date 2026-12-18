// The launcher owns the folder, optional title, the New worktree choice and Create state.
// The form opens on the most recently active project. The last Agent/model per host is
// preferences.ts, applied by the screen under the draft's saved selection. A folder a read proved
// missing is dropped for a fallback project (dropMissingFolder/fallbackProject).
import { computed, signal } from "nsh";
import type { CatalogProject, HostStore } from "../../core";
import { projectOptions } from "../../core";

/** `initialFolder`: the route's `folder` ("New session in this project"). */
export function newSessionForm(host: () => HostStore | undefined, initialFolder?: string) {
  const projects = computed(() => {
    const current = host();
    if (!current) return [] as CatalogProject[];
    return projectOptions(current.projects(), current.controlFolder() ?? "", current.hiddenProjectIDs());
  });
  const chosenFolder = signal(initialFolder ?? "");
  // Folders a read proved missing (deleted while the form was open). The form does not move
  // back to one on its own; picking it again explicitly clears it.
  const missingFolders = signal<readonly string[]>([]);
  const isMissing = (folder: string) => missingFolders().includes(folder);
  const projectIsMissing = (project: CatalogProject) =>
    isMissing(project.canonical) || (project.sandboxes?.some((sandbox) => isMissing(sandbox)) ?? false);
  /** The chosen project's folder, else the most recently active project's. */
  const folder = computed(() => {
    const chosen = chosenFolder();
    if (chosen && !isMissing(chosen)) return chosen;
    const recent = [...projects()]
      .filter((project) => !projectIsMissing(project))
      .sort((a, b) => (b.time.active ?? 0) - (a.time.active ?? 0))[0];
    return recent?.canonical ?? "";
  });
  const project = computed(() => projects().find((entry) => entry.canonical === folder() || entry.sandboxes?.includes(folder())));
  const title = signal("");
  // New worktree: OpenCode's worktree.create for a git project before the session; its name is optional.
  const worktree = signal(false);
  const worktreeName = signal("");
  const worktreeProject = computed(() => {
    const current = project();
    return current?.vcs === "git" ? current : undefined;
  });
  const status = signal<"editing" | "pending" | "failed" | "complete">("editing");
  const error = signal<string | null>(null);

  return {
    projects,
    folder,
    project,
    title,
    worktree,
    worktreeName,
    worktreeProject,
    /** What Create sends to `worktree.create`, or undefined when it makes no worktree. */
    worktreeRequest(): { projectID: string; name?: string } | undefined {
      const target = worktreeProject();
      if (!worktree() || !target) return undefined;
      const name = worktreeName().trim();
      return { projectID: target.id, ...(name ? { name } : {}) };
    },
    error: () => error(),
    setError: (message: string | null) => error.set(message),
    setStatus: (next: "editing" | "pending" | "failed" | "complete") => status.set(next),
    pending: () => status() === "pending",
    pickFolder(next: string) {
      if (next === folder()) return;
      if (isMissing(next)) missingFolders.set(missingFolders().filter((entry) => entry !== next));
      chosenFolder.set(next);
      error.set(null);
    },
    /**
     * A read proved `target` gone (such as one removed while the form was open): stop targeting
     * it, move to the fallback project and clear the error. False
     * when the form no longer targets that folder, or a Create is in flight.
     */
    dropMissingFolder(target: string): boolean {
      if (status() === "pending" || status() === "complete" || folder() !== target) return false;
      if (!isMissing(target)) missingFolders.set([...missingFolders(), target]);
      if (chosenFolder() === target) chosenFolder.set("");
      status.set("editing");
      error.set(null);
      return true;
    },
    missingFolders,
  };
}

export type NewSessionForm = ReturnType<typeof newSessionForm>;

/** Returns the reason the destination is unavailable, or undefined when a folder is chosen. */
export function destinationReason(folder: string): string | undefined {
  return folder ? undefined : "Choose a project first";
}