// Dev entry for Track C (commit box, branch button + sheet, sync actions, history + commit diff):
// the fixture Core with two synthetic repositories (aurora, harbor-api) and a small page that
// mounts the same slots the Changes tab fills, plus a repository switcher standing in for Track B's.
// The page is a plain View (no app Window) so the same entry runs headless, on the Mac and on a
// phone; `registerGitComponents()` fills the five slots and registers the dialogs and the
// dirty-branch overlay exactly as production does.
//
// Host events (app.host.send):
//   "git.select" { root }           select the repository root (aurora or harbor-api)
//   "git.openCommit" { sha }        open the commit diff for a SHA (also switches to commitDiff)
//   "git.surface" { surface }       "commit" | "history" | "commitDiff" (which body to show)
//   "git.active" { on }             whether the Changes tab is showing (the contract's active)
//   "git.link" { status }           "online" | "offline" | "connecting" (the fixture link's status)
//   "git.fail" { action, error, persist? }  the next call of `action` (all calls while persist) answers with its refusal text
//   "git.restore" { action }        drop a persistent git.fail for `action`
//   "git.throw" { action, message } the next call of `action` rejects with `message`
//   "git.delay" { action, ms }      delay the next call of `action` by ms (pending states)
//   "git.patch" { root, patch }     merge fields into a FakeRepo and emit filesystem.changed and vcs.branch.updated (upstream, ahead, branches, commits, ...)
//   "git.statusMock" { answer }     merge fields into every status answer until answer is null (operation, detached, ...)
//   "git.commitDiffMock" { root, sha, answer }  the next commitDiff answer is `answer` (binary, tooLarge, truncated, long patches)
//   "git.discard" { root, paths, untracked? }   call Track C's registered gitDialogs().confirmDiscard; the answer lands in DISCARD_KEY
//   "git.dirtySwitch" { root, branch }          call Track C's registered gitDialogs().confirmDirtySwitch; the answer lands in SWITCH_KEY
//
// Every host.git.* call is recorded in Storage under CALLS_KEY (method, directory, args and the
// repository's public state after the call), so tests assert on the directory each action used and
// on what it changed, without reaching into the app's engine. `onRepoChanged` calls count in
// REPO_CHANGED_KEY.
import type { App } from "nsh/test";
import { effect, host, mount, signal, Storage, untracked, View } from "nsh";
import { OverlayLayer } from "../../../app";
import { AppearanceProvider } from "../../../ui/appearance";
import { createFixtureCore, fixtureLink, fixtureTransport, type FakeTransport } from "../../../core/fixtures";
import { Pressable, ToastHost, UiText } from "../../../ui";
import { BranchButtonSlot, CommitBoxSlot, CommitDiffSlot, HistorySectionSlot, SyncActionsSlot, type GitChangesContext } from "../contracts";
import { registerGitComponents as registerTrackC } from "../register-c";
import { gitDialogs } from "../dialogs";
import { AU, HARBOR, seedRepos } from "./fixture";

export type Surface = "commit" | "history" | "commitDiff";

export const CALLS_KEY = "@hoorse:dev/git-calls";
/** Track C's registered `gitDialogs().confirmDiscard` answer ("true" | "false"), per test. */
export const DISCARD_KEY = "@hoorse:dev/git-discard-answer";
/** Track C's registered `gitDialogs().confirmDirtySwitch` answer ("commit" | "stash" | "cancel"). */
export const SWITCH_KEY = "@hoorse:dev/git-dirty-switch-answer";
/** Counts Track C's `onRepoChanged` calls (a mutation changed the repository). */
export const REPO_CHANGED_KEY = "@hoorse:dev/git-repo-changed";
export const core = createFixtureCore({ offlineHost: false });
export const transport: FakeTransport = fixtureTransport(core);
const selected = signal<string>(AU);
const shown = signal<Surface>("commit");
const openedSha = signal<string>("");
// Whether the Changes tab is the one showing (the contract's `active`); off stops every read.
const active = signal(true);
let repoChangedCount = 0;

function noteRepoChanged() {
  repoChangedCount++;
  void Storage.setItem(REPO_CHANGED_KEY, String(repoChangedCount)).catch(() => {});
}

/** The session folder the panel belongs to: a folder holding both repositories, not either root. */
export const SESSION_FOLDER = "/Users/demo/code";
const scope = { hostId: "local", folder: SESSION_FOLDER, sessionId: "ses_fx_idle" };

function context(): GitChangesContext {
  return {
    scope,
    host: () => core.host("local"),
    selectedRepoRoot: () => selected(),
    selectRepoRoot: (root: string) => selected.set(root),
    active: () => active(),
    onRepoChanged: noteRepoChanged,
  };
}

seedRepos((directory) => transport.git.repo(directory));

type GitMethod = "status" | "branches" | "commits" | "commitDiff" | "stage" | "commit" | "checkoutBranch" | "stash" | "sync";

/** The repository's public state after a call: what a test needs to assert an action landed here. */
function snapshot(directory: string) {
  const repo = transport.git.repo(directory);
  return {
    branch: repo.branch.current ?? null,
    upstream: repo.upstream ?? null,
    ahead: repo.ahead ?? 0,
    behind: repo.behind ?? 0,
    staged: [...(repo.staged ?? [])],
    working: repo.working.map((file) => file.file),
    branches: [...(repo.branches ?? [])],
    commitMessages: [...(repo.commitMessages ?? [])],
    stashes: [...(repo.stashes ?? [])],
    syncs: [...(repo.syncs ?? [])],
    commits: (repo.commits ?? []).map((commit) => commit.sha),
  };
}

/** One recorded host.git.* call, as the tests read it back. */
export interface RecordedCall {
  method: string;
  directory: string;
  args: unknown[];
  state: ReturnType<typeof snapshot>;
  refused?: string;
  threw?: string;
}

export const recordedCalls = (app: App) => JSON.parse(app.storage()[CALLS_KEY] ?? "[]") as RecordedCall[];
export const callsOf = (app: App, method: string) => recordedCalls(app).filter((call) => call.method === method);

const calls: unknown[] = [];
function record(method: GitMethod, directory: unknown, args: unknown[], after: () => void) {
  const result = after();
  calls.push({ method, directory, args, state: snapshot(String(directory ?? "")) });
  void Storage.setItem(CALLS_KEY, JSON.stringify(calls.slice(-80))).catch(() => {});
  return result;
}

// Wrap the fixture's git calls so each one is logged with its directory (and can be delayed or
// refused by the host events below). `latest` maps each method to its instrumented wrapper so a
// test can restore a persistent override.
const latest: Partial<Record<GitMethod, (...args: unknown[]) => unknown>> = {};
let statusOverride: Record<string, unknown> | null = null;
(function instrument() {
  const git = transport.git as unknown as Record<string, (...args: unknown[]) => unknown>;
  const methods: GitMethod[] = ["status", "branches", "commits", "commitDiff", "stage", "commit", "checkoutBranch", "stash", "sync"];
  for (const method of methods) {
    const original = git[method] as (...args: unknown[]) => unknown;
    const wrapped = (...args: unknown[]) =>
      record(method, args[0], args.slice(1), () => {
        const answer = original.apply(git, args);
        if (method === "status" && statusOverride) return { ...(answer as Record<string, unknown>), ...statusOverride };
        return answer;
      });
    latest[method] = wrapped;
    git[method] = wrapped;
  }
})();

host.on<{ root: string }>("git.select", (data) => selected.set(data.root));
host.on<{ sha: string }>("git.openCommit", (data) => {
  openedSha.set(data.sha);
  shown.set("commitDiff");
});
host.on<{ surface: Surface }>("git.surface", (data) => shown.set(data.surface));
host.on<{ on: boolean }>("git.active", (data) => active.set(data.on));
host.on<{ status: "online" | "offline" | "connecting" }>("git.link", (data) => fixtureLink(core).setStatus(data.status));
host.on<{ root: string; patch: Record<string, unknown> }>("git.patch", (data) => {
  // Emit through `update` so subscribers re-read (a test changing a repo's branches, upstream, ahead/behind or commits).
  transport.git.update(data.root, (repo) => Object.assign(repo, data.patch));
  // A branch, upstream or commit change comes with the branch event OpenCode sends; file writes alone no
  // longer re-read the branch list or the history on a fast beat.
  transport.emit("vcs.branch.updated", {}, { location: { directory: data.root } });
});
host.on<{ action: GitMethod; ms: number }>("git.delay", (data) => {
  const git = transport.git as unknown as Record<string, (...args: unknown[]) => unknown>;
  // Over whatever answers now, so a `git.fail` sent first is delayed too.
  const wrapped = git[data.action] as (...args: unknown[]) => unknown;
  git[data.action] = (...args: unknown[]) => {
    git[data.action] = wrapped;
    // `wrapped` records the call once when it actually runs.
    return new Promise((resolve) => {
      setTimeout(() => resolve(wrapped.apply(git, args)), data.ms);
    });
  };
});
/** Restores one method's instrumented wrapper after a persistent `git.fail`. */
host.on<{ action: GitMethod }>("git.restore", (data) => {
  const git = transport.git as unknown as Record<string, (...args: unknown[]) => unknown>;
  const wrapped = latest[data.action];
  if (wrapped) git[data.action] = wrapped;
});
host.on<{ action: GitMethod; message: string }>("git.throw", (data) => {
  const git = transport.git as unknown as Record<string, (...args: unknown[]) => unknown>;
  const wrapped = latest[data.action] ?? (git[data.action] as (...args: unknown[]) => unknown);
  git[data.action] = (...args: unknown[]) => {
    git[data.action] = wrapped;
    calls.push({ method: data.action, directory: args[0], args: args.slice(1), state: snapshot(String(args[0] ?? "")), threw: data.message });
    void Storage.setItem(CALLS_KEY, JSON.stringify(calls.slice(-80))).catch(() => {});
    return Promise.reject(new Error(data.message));
  };
});
// Track C's registered dialogs, as Track B reaches them through `gitDialogs()`: the answer lands
// in Storage (the test presses the real dialog's buttons).
host.on<{ root: string; paths: string[]; untracked?: boolean }>("git.discard", (data) => {
  void gitDialogs
    .confirmDiscard({ scope, repoRoot: data.root, paths: data.paths, untracked: data.untracked })
    .then((ok) => Storage.setItem(DISCARD_KEY, String(ok)))
    .catch(() => {});
});
host.on<{ root: string; branch: string }>("git.dirtySwitch", (data) => {
  void gitDialogs
    .confirmDirtySwitch({ scope, repoRoot: data.root, branch: data.branch })
    .then((choice) => Storage.setItem(SWITCH_KEY, choice))
    .catch(() => {});
});
// Status fields merged over the fixture's own until cleared (`answer: null`): an in-progress
// operation (merge/rebase) is not a field FakeRepo can hold, and both the commit box and the sync
// actions read status, so a one-shot answer would race between the two readers.
host.on<{ answer: Record<string, unknown> | null }>("git.statusMock", (data) => {
  statusOverride = data.answer;
  // Re-read the mounted readers.
  transport.git.update(AU, () => {});
  transport.git.update(HARBOR, () => {});
});
// One-shot commit-diff answer for a (root, sha): binary files, too-large files, a truncated flag or
// a patch far longer than the viewport cannot be expressed through FakeRepo's bounded patch type.
host.on<{ root: string; sha: string; answer: Record<string, unknown> }>("git.commitDiffMock", (data) => {
  const git = transport.git as unknown as Record<string, (...args: unknown[]) => unknown>;
  const wrapped = git.commitDiff as (...args: unknown[]) => unknown;
  git.commitDiff = (...args: unknown[]) => {
    git.commitDiff = wrapped;
    return Promise.resolve({ files: [], truncated: false, error: null, ...data.answer });
  };
  // Emit so a mounted commit diff re-reads with the mock in place.
  transport.git.update(data.root, () => {});
});
host.on<{ action: GitMethod; error: string; persist?: boolean }>("git.fail", (data) => {
  const git = transport.git as unknown as Record<string, (...args: unknown[]) => unknown>;
  const wrapped = latest[data.action] ?? (git[data.action] as (...args: unknown[]) => unknown);
  const fail = (...args: unknown[]) => {
    if (!data.persist) git[data.action] = wrapped;
    const answer =
      data.action === "sync"
        ? { ok: false, error: data.error, summary: null }
        : data.action === "branches"
          ? { current: null, branches: [], error: data.error }
          : data.action === "commits"
            ? { baseRef: null, commits: [], error: data.error }
            : data.action === "commitDiff"
              ? { files: [], truncated: false, error: data.error }
              : data.action === "checkoutBranch"
                ? { error: data.error, reason: null }
                : { error: data.error };
    calls.push({ method: data.action, directory: args[0], args: args.slice(1), state: snapshot(String(args[0] ?? "")), refused: data.error });
    void Storage.setItem(CALLS_KEY, JSON.stringify(calls.slice(-80))).catch(() => {});
    return answer;
  };
  git[data.action] = fail;
});

function Page() {
  // Fill Track C's slots once the page exists.
  let ready = false;
  effect(() => {
    if (ready) return;
    ready = true;
    untracked(() => registerTrackC());
  });
  return (
    <View class="flex-1 bg-surface0" testID="git-dev-page">
      <View class="flex-row items-center gap-2 border-b border-border px-3 py-2" testID="git-dev-toolbar">
        <BranchButtonSlot.Outlet {...context()} />
        <SyncActionsSlot.Outlet {...context()} />
      </View>
      <View class="min-h-0 flex-1 gap-2 p-3" testID="git-dev-switcher">
        <View class="shrink-0 flex-row gap-2" testID="git-dev-repos">
          <Pressable
            role="button"
            class={`min-h-[32px] flex-row items-center rounded-(--radius-row-6) border border-border px-3 ${selected() === AU ? "bg-surface2" : ""}`}
            accessibilityLabel="Select aurora repository"
            accessibilityState={{ selected: selected() === AU }}
            testID="git-dev-select-aurora"
            onPress={() => selected.set(AU)}
          >
            <UiText size="sm">{"aurora"}</UiText>
          </Pressable>
          <Pressable
            role="button"
            class={`min-h-[32px] flex-row items-center rounded-(--radius-row-6) border border-border px-3 ${selected() === HARBOR ? "bg-surface2" : ""}`}
            accessibilityLabel="Select harbor-api repository"
            accessibilityState={{ selected: selected() === HARBOR }}
            testID="git-dev-select-harbor"
            onPress={() => selected.set(HARBOR)}
          >
            <UiText size="sm">{"harbor-api"}</UiText>
          </Pressable>
        </View>
        <If when={shown() === "commit"}>
          <View class="shrink-0" testID="git-dev-surface-commit">
            <CommitBoxSlot.Outlet {...context()} />
          </View>
        </If>
        <If when={shown() === "history"}>
          <View class="min-h-0 flex-1" testID="git-dev-surface-history">
            <HistorySectionSlot.Outlet
              {...context()}
              onOpenCommit={(sha: string) => {
                openedSha.set(sha);
                shown.set("commitDiff");
              }}
            />
          </View>
        </If>
        <If when={shown() === "commitDiff"}>
          <View class="min-h-0 flex-1" testID="git-dev-surface-commit-diff">
            <CommitDiffSlot.Outlet
              scope={scope}
              host={() => core.host("local")}
              repoRoot={() => selected()}
              sha={() => openedSha()}
              active={() => active()}
              onBack={() => shown.set("history")}
            />
          </View>
        </If>
      </View>
      <OverlayLayer />
      <ToastHost topOffset={0} />
    </View>
  );
}

mount(() => (
  <AppearanceProvider>
    <Page />
  </AppearanceProvider>
));
