// The launcher form's folder fallback (new-session/state.ts, dropMissingFolder): a folder a read proved
// missing stops being targeted, the form moves to the most recently active project that is not missing,
// and the error clears. The last two tests cover the remembered pick (preferences.ts): a failed save keeps
// it for the run, and concurrent picks are each kept.
//   nsh test src/features/new-session/state.test.ts
import { expect, test } from "nsh/test";
import { Storage } from "nsh";
import type { CatalogProject, HostStore } from "../../core";
import { loadNewSessionPreferences, NEW_SESSION_PREFERENCES_KEY, rememberedSelection, rememberSelection } from "./preferences";
import { newSessionForm } from "./state";

const project = (id: string, canonical: string, active: number): CatalogProject =>
  ({ id, canonical, sandboxes: [], time: { created: active, updated: active, active } }) as CatalogProject;

const hostWith = (projects: CatalogProject[], hidden: string[] = []) =>
  () =>
    ({
      projects: () => projects,
      controlFolder: () => "",
      hiddenProjectIDs: () => hidden,
    }) as unknown as HostStore;

const A = project("a", "/repo/a", 300);
const B = project("b", "/repo/b", 200);
const C = project("c", "/repo/c", 100);

test("New worktree is offered for a git project and off by default; the folder change keeps the choice", () => {
  const git = { ...project("g", "/repo/g", 400), vcs: "git" } as CatalogProject;
  const form = newSessionForm(hostWith([git, A]));
  expect(form.worktreeProject()?.id).toBe("g");
  expect(form.worktree()).toBe(false);
  form.worktree.set(true);
  form.worktreeName.set("  retry  ");
  expect(form.worktreeRequest()).toEqual({ projectID: "g", name: "retry" });
  form.worktreeName.set("   ");
  expect(form.worktreeRequest()).toEqual({ projectID: "g" });
  // A project without git (or no project) offers none, and Create makes no worktree there.
  form.pickFolder("/repo/a");
  expect(form.worktreeProject()).toBeUndefined();
  expect(form.worktreeRequest()).toBeUndefined();
});

test("the form opens on the most recently active project, or the route's folder", () => {
  expect(newSessionForm(hostWith([C, A, B])).folder()).toBe("/repo/a");
  expect(newSessionForm(hostWith([C, A, B]), "/repo/b").folder()).toBe("/repo/b");
});

test("the picker leaves out throwaway folders the host marked and the projects the user hid", () => {
  // The plugin marks a project in a temp root `temporary`; a hidden id comes from `projects.hide`.
  const scratch = { ...project("scratch", "/private/tmp/claude/scratchpad", 900), temporary: true } as CatalogProject;
  const verify = project("verify", "/Users/me/.local/state/hoorse/oc-plugin-move/verify", 800);
  const form = newSessionForm(hostWith([scratch, verify, A, B, C], ["verify"]));
  expect(form.projects().map((entry) => entry.id)).toEqual(["a", "b", "c"]);
  // Neither is the most recently active project the form opens on.
  expect(form.folder()).toBe("/repo/a");
  // Showing the hidden one again lists it; the throwaway one stays out.
  expect(newSessionForm(hostWith([scratch, verify, A, B, C])).projects().map((entry) => entry.id)).toEqual(["a", "b", "c", "verify"]);
});

test("dropMissingFolder moves a deleted folder's form to the fallback project and clears the error", () => {
  const form = newSessionForm(hostWith([A, B, C]), "/repo/a");
  form.setError("Folder does not exist");
  expect(form.dropMissingFolder("/repo/a")).toBe(true);
  expect(form.folder()).toBe("/repo/b");
  expect(form.error()).toBe(null);
  // A second missing folder falls to the last project standing.
  expect(form.dropMissingFolder("/repo/b")).toBe(true);
  expect(form.folder()).toBe("/repo/c");
  expect(form.dropMissingFolder("/repo/c")).toBe(true);
  expect(form.folder()).toBe("");
});

test("dropMissingFolder ignores a folder the form no longer targets, and holds while Create is pending", () => {
  const form = newSessionForm(hostWith([A, B, C]), "/repo/a");
  expect(form.dropMissingFolder("/repo/b")).toBe(false);
  expect(form.folder()).toBe("/repo/a");
  form.setStatus("pending");
  expect(form.dropMissingFolder("/repo/a")).toBe(false);
  expect(form.folder()).toBe("/repo/a");
});

test("picking a missing folder again targets it (explicit choice wins over the proof)", () => {
  const form = newSessionForm(hostWith([A, B, C]), "/repo/a");
  form.dropMissingFolder("/repo/a");
  expect(form.folder()).toBe("/repo/b");
  form.pickFolder("/repo/a");
  expect(form.folder()).toBe("/repo/a");
});
test("a failed save still rejects, and the pick is kept for the rest of the run", async () => {
  const setItem = Storage.setItem;
  Storage.setItem = async () => {
    throw new Error("Storage is full");
  };
  let failure = "";
  try {
    await rememberSelection("unsaved-host", { agent: "build" });
  } catch (error) {
    failure = (error as Error).message;
  } finally {
    Storage.setItem = setItem;
  }
  expect(failure).toBe("Storage is full");
  expect(rememberedSelection("unsaved-host")?.agent).toBe("build");
});

test("concurrent picks are each kept, in the saved file too", async () => {
  await loadNewSessionPreferences();
  await Promise.all([rememberSelection("host-a", { agent: "build" }), rememberSelection("host-b", { agent: "plan" })]);
  expect(rememberedSelection("host-a")?.agent).toBe("build");
  expect(rememberedSelection("host-b")?.agent).toBe("plan");
  const saved = JSON.parse((await Storage.getItem(NEW_SESSION_PREFERENCES_KEY)) ?? "null") as {
    selections: Record<string, { agent?: string }>;
  };
  expect(saved.selections["host-a"]?.agent).toBe("build");
  expect(saved.selections["host-b"]?.agent).toBe("plan");
});
