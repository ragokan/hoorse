// The Sources form's model (docs/forms.md): the host-stored sources draft (one project, Your items, the Pull
// requests view's repositories), the project and repository fields' normalization and validation, and the
// rev-checked save. One model per opening.
import { signal } from "nsh";
import {
  BOARD,
  type BoardMineResponse,
  type BoardProjectResponse,
  type BoardPullsResponse,
  type BoardRepoSource,
  type BoardSourcesInput,
  type BoardSourcesResponse,
} from "@hoorse/protocol/board";
import type { BoardFailure } from "../api";

/** "owner/projects/N" from a pasted ref or GitHub project URL, else null. */
export function normalizeProjectInput(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const direct = /^([A-Za-z0-9][A-Za-z0-9-]*)\/projects\/(\d+)$/.exec(trimmed);
  const url = direct
    ? null
    : /^https?:\/\/(?:www\.)?github\.com\/(?:orgs|users)\/([A-Za-z0-9][A-Za-z0-9-]*)\/projects\/(\d+)(?:\/views\/\d+)?\/?(?:[?#].*)?$/i.exec(
        trimmed,
      );
  const owner = (direct ?? url)?.[1]?.toLowerCase();
  const number = (direct ?? url)?.[2];
  if (!owner || !number || !/^[1-9]\d{0,6}$/.test(number)) return null;
  return `${owner}/projects/${Number(number)}`;
}

/** "owner/name" from that spelling or a GitHub repository URL (any page under it), else null. */
export function normalizeRepoInput(text: string): string | null {
  const trimmed = text.trim().replace(/\.git$/, "");
  const match =
    /^([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]{1,100})$/.exec(trimmed) ??
    /^(?:https?:\/\/)?(?:www\.)?github\.com\/([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]{1,100})(?:[/?#].*)?$/i.exec(trimmed);
  if (!match || match[2] === "." || match[2] === "..") return null;
  return `${match[1]}/${match[2]}`;
}

/** A Repositories row: one repository, its scope, its switch, and whether it is suggested (derived, not saved). */
export interface RepoRow {
  repo: string;
  prs: BoardRepoSource["prs"];
  on: boolean;
  suggested: boolean;
}

/** The row's second line from the last `board.pulls`: "all open PRs · 13 open", "your PRs · 4 open", or the repository's error. */
export function repoHint(row: Pick<RepoRow, "repo" | "prs">, pulls: BoardPullsResponse | null): string {
  const read = pulls?.repos.find((entry) => entry.repo.toLowerCase() === row.repo.toLowerCase());
  // A new repository, or a scope changed since: the next read checks it (PLAN-v2 §1.16 #12).
  if (!read || read.prs !== row.prs) return row.prs === "all" ? "all open PRs · checked on the next read" : "your PRs · checked on the next read";
  if (read.error) return read.error;
  return row.prs === "all" ? `all open PRs · ${read.open} open` : `your PRs · ${read.open} open`;
}

const sameRepos = (a: readonly BoardRepoSource[] | null, b: readonly BoardRepoSource[] | null) =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.length === b.length &&
    a.every((entry, index) => entry.repo.toLowerCase() === b[index]!.repo.toLowerCase() && entry.prs === b[index]!.prs));

/** The device's local midnight (the Board's "Shipped today" `since`). */
export function localMidnight(now = Date.now()): number {
  const date = new Date(now);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/** The Status options a project read returned ("No Status" has no option id and is not counted). */
export function projectStatusCount(columns: readonly { option: string | null }[]): number {
  return columns.filter((column) => column.option !== null).length;
}

export interface ProjectSummary {
  ref: string;
  title: string;
  total: number;
  statuses: number;
}

/** What the Project row shows from a board.project answer: the title, item count and status count. */
export function projectSummary(ref: string, response: BoardProjectResponse): ProjectSummary | null {
  if (!response.project) return null;
  return {
    ref,
    title: response.project.title,
    total: response.total,
    statuses: projectStatusCount(response.columns),
  };
}

export type MineKey = "assigned" | "authored" | "reviews";
const MINE_KEYS: readonly MineKey[] = ["assigned", "authored", "reviews"];

export interface MineCounts {
  assigned: number;
  authored: number;
  authoredRepos: number;
  reviews: number;
}

/** The three switches' live counts from a board.mine answer (null when gh couldn't read it). */
export function mineCounts(response: BoardMineResponse | null | undefined): MineCounts | null {
  if (!response || response.gh !== "ok") return null;
  const login = response.login?.toLowerCase();
  const open = response.entries.filter((entry) => entry.item.state === "open" || entry.item.state === "draft");
  const assignedEntries = open.filter((entry) => entry.item.kind === "issue");
  const authoredEntries = open.filter(
    (entry) => entry.item.kind === "pr" && (!login || !entry.item.author || entry.item.author.toLowerCase() === login),
  );
  return {
    assigned: assignedEntries.length,
    authored: authoredEntries.length,
    authoredRepos: new Set(authoredEntries.map((entry) => entry.item.repo.toLowerCase())).size,
    reviews: open.filter((entry) => entry.reason === "review-requested").length,
  };
}

/** The switch's hint line: "1 open", "5 open in 2 repositories", "none right now". */
export function mineHint(key: MineKey, counts: MineCounts | null): string | undefined {
  if (!counts) return undefined;
  if (key === "assigned") return counts.assigned > 0 ? `${counts.assigned} open` : "none right now";
  if (key === "authored") {
    if (counts.authored === 0) return "none right now";
    return `${counts.authored} open in ${counts.authoredRepos} ${counts.authoredRepos === 1 ? "repository" : "repositories"}`;
  }
  return counts.reviews > 0 ? `${counts.reviews} open` : "none right now";
}

export type ProjectCheck = { ok: true } | { ok: false; message: string };
export type SaveOutcome = "saved" | "stale" | "outdated" | "error" | "busy";

export class SourcesModel {
  readonly loading = signal(true);
  readonly loaded = signal(false);
  readonly outdated = signal(false);
  readonly loadError = signal<string | null>(null);
  readonly rev = signal(0);
  readonly savedProject = signal<string | null>(null);
  readonly suggested = signal<string | null>(null);
  /** The draft's explicit project; null with cleared false falls back to suggested. */
  readonly project = signal<string | null>(null);
  readonly cleared = signal(false);
  readonly mine = signal<BoardSourcesInput["mine"]>({ assigned: true, authored: true, reviews: true });
  private readonly baseMine = signal<BoardSourcesInput["mine"]>({ assigned: true, authored: true, reviews: true });
  readonly editing = signal(false);
  readonly input = signal("");
  readonly inputError = signal<string | null>(null);
  readonly validating = signal(false);
  readonly saving = signal(false);
  readonly saveError = signal<string | null>(null);
  /** The host's sources.get answered a `repos` key: an older plugin has no Repositories group, and is never sent one. */
  readonly reposKnown = signal(false);
  readonly savedRepos = signal<BoardRepoSource[] | null>(null);
  readonly repoRows = signal<RepoRow[]>([]);
  /** A row was switched, scoped or added: Save sends the list. */
  readonly reposTouched = signal(false);
  readonly addingRepo = signal(false);
  readonly repoInput = signal("");
  readonly repoError = signal<string | null>(null);

  /** A read is starting: controls wait; a previous failure clears. */
  beginLoad(): void {
    this.loading.set(true);
    this.loaded.set(false);
    this.outdated.set(false);
    this.loadError.set(null);
    this.saveError.set(null);
    this.editing.set(false);
    this.input.set("");
    this.inputError.set(null);
    this.validating.set(false);
    this.cancelRepo();
  }

  /** A sources.get answer seeds a fresh editing lifetime. */
  seed(response: BoardSourcesResponse): void {
    this.loading.set(false);
    this.loaded.set(true);
    this.outdated.set(false);
    this.loadError.set(null);
    this.rev.set(response.rev);
    this.savedProject.set(response.project);
    this.suggested.set(response.suggested);
    this.project.set(response.project);
    this.cleared.set(false);
    this.mine.set({ ...response.mine });
    this.baseMine.set({ ...response.mine });
    this.editing.set(false);
    this.input.set("");
    this.inputError.set(null);
    this.validating.set(false);
    this.saveError.set(null);
    this.reposKnown.set(response.repos !== undefined);
    this.savedRepos.set(response.repos ? response.repos.map(({ repo, prs }) => ({ repo, prs })) : null);
    this.repoRows.set((response.repos ?? []).map(({ repo, prs }) => ({ repo, prs, on: true, suggested: false })));
    this.reposTouched.set(false);
    this.cancelRepo();
  }

  /** With no repositories saved, the last board.pulls's derived ones show as suggested rows until one is touched. */
  seedDerived(pulls: BoardPullsResponse): void {
    if (!this.reposKnown() || this.savedRepos() !== null || this.reposTouched() || !pulls.derived) return;
    this.repoRows.set(pulls.repos.map(({ repo, prs }) => ({ repo, prs, on: true, suggested: true })));
  }

  failLoad(failure: BoardFailure): void {
    this.loading.set(false);
    this.loaded.set(false);
    this.outdated.set(failure.kind === "outdated");
    this.loadError.set(failure.kind === "outdated" ? null : failure.message);
    this.saveError.set(null);
  }

  /** After stale_rev: keep the draft, take the re-read rev and baselines so the next Save can land. */
  adoptFresh(response: BoardSourcesResponse): void {
    this.rev.set(response.rev);
    this.savedProject.set(response.project);
    this.suggested.set(response.suggested);
    this.baseMine.set({ ...response.mine });
    this.reposKnown.set(response.repos !== undefined);
    this.savedRepos.set(response.repos ? response.repos.map(({ repo, prs }) => ({ repo, prs })) : null);
  }

  effectiveProject(): string | null {
    if (this.cleared()) return null;
    return this.project() ?? this.suggested();
  }

  isSuggested(): boolean {
    return !this.cleared() && this.savedProject() === null && this.project() === null && this.suggested() !== null;
  }

  changed(): boolean {
    if (this.effectiveProject() !== this.savedProject()) return true;
    if (this.reposChanged()) return true;
    const mine = this.mine();
    const base = this.baseMine();
    return MINE_KEYS.some((key) => mine[key] !== base[key]);
  }

  /** The repositories Save would store: the rows switched on; none on goes back to suggested (null). */
  reposDraft(): BoardRepoSource[] | null {
    const on = this.repoRows().filter((row) => row.on);
    return on.length === 0 ? null : on.map(({ repo, prs }) => ({ repo, prs }));
  }

  reposChanged(): boolean {
    return this.reposKnown() && this.reposTouched() && !sameRepos(this.reposDraft(), this.savedRepos());
  }

  private editRows(edit: (rows: RepoRow[]) => RepoRow[]): void {
    if (this.saving()) return;
    // A touched list is the one Save stores: no row is a suggestion any more.
    this.repoRows.set(edit(this.repoRows()).map((row) => (row.suggested ? { ...row, suggested: false } : row)));
    this.reposTouched.set(true);
    this.saveError.set(null);
  }

  setRepoOn(repo: string, on: boolean): void {
    this.editRows((rows) => rows.map((row) => (row.repo === repo ? { ...row, on } : row)));
  }

  setRepoScope(repo: string, prs: BoardRepoSource["prs"]): void {
    this.editRows((rows) => rows.map((row) => (row.repo === repo ? { ...row, prs } : row)));
  }

  beginRepo(): void {
    if (this.saving()) return;
    this.addingRepo.set(true);
    this.repoInput.set("");
    this.repoError.set(null);
  }

  cancelRepo(): void {
    this.addingRepo.set(false);
    this.repoInput.set("");
    this.repoError.set(null);
  }

  setRepoInput(value: string): void {
    this.repoInput.set(value);
    this.repoError.set(null);
  }

  /** Adds the field's repository, every open PR, to the draft; GitHub checks it on the next read (PLAN-v2 §1.16 #12). */
  addRepo(): boolean {
    if (this.saving()) return false;
    const repo = normalizeRepoInput(this.repoInput());
    if (!repo) {
      this.repoError.set("Use owner/name or a GitHub repository URL");
      return false;
    }
    const rows = this.repoRows();
    if (rows.some((row) => row.repo.toLowerCase() === repo.toLowerCase())) {
      this.repoError.set("That repository is listed already");
      return false;
    }
    if (rows.filter((row) => row.on).length >= BOARD.maxRepos) {
      this.repoError.set(`At most ${BOARD.maxRepos} repositories`);
      return false;
    }
    this.editRows((list) => [...list, { repo, prs: "all", on: true, suggested: false }]);
    this.cancelRepo();
    return true;
  }

  canSave(): boolean {
    return this.loaded() && !this.outdated() && !this.saving() && !this.validating() && this.changed();
  }

  setMine(key: MineKey, value: boolean): void {
    this.mine.set({ ...this.mine(), [key]: value });
    this.saveError.set(null);
  }

  beginChange(): void {
    if (this.saving()) return;
    this.editing.set(true);
    this.input.set(this.effectiveProject() ?? "");
    this.inputError.set(null);
    this.saveError.set(null);
  }

  cancelChange(): void {
    if (this.validating()) return;
    this.editing.set(false);
    this.input.set("");
    this.inputError.set(null);
  }

  setInput(value: string): void {
    this.input.set(value);
    this.inputError.set(null);
    this.saveError.set(null);
  }

  /** Format-checks the field, then checks the project with `check` (one board.project read) before adding it to the draft. */
  async addProject(check: (ref: string) => Promise<ProjectCheck>): Promise<boolean> {
    if (this.validating() || this.saving()) return false;
    const ref = normalizeProjectInput(this.input());
    if (!ref) {
      this.inputError.set("Use owner/projects/N or a GitHub project URL");
      return false;
    }
    this.validating.set(true);
    this.inputError.set(null);
    this.saveError.set(null);
    try {
      const result = await check(ref);
      if (!result.ok) {
        this.inputError.set(result.message);
        return false;
      }
      this.project.set(ref);
      this.cleared.set(false);
      this.editing.set(false);
      this.input.set("");
      return true;
    } finally {
      this.validating.set(false);
    }
  }

  clearProject(): void {
    if (this.saving()) return;
    this.project.set(null);
    this.cleared.set(true);
    this.editing.set(false);
    this.input.set("");
    this.inputError.set(null);
    this.saveError.set(null);
  }

  /** Saves the draft with the rev it was shown; on stale_rev re-reads and keeps the draft so Save can be pressed again. */
  async submit(
    save: (input: BoardSourcesInput, rev: number) => Promise<BoardSourcesResponse>,
    reload: () => Promise<BoardSourcesResponse>,
    classify: (error: unknown) => BoardFailure,
  ): Promise<SaveOutcome> {
    if (this.saving() || !this.loaded() || this.outdated() || !this.changed()) return "busy";
    const input: BoardSourcesInput = { project: this.effectiveProject(), mine: { ...this.mine() } };
    // Only a host that answered `repos` is sent them, and only when they changed: omitted keeps what is stored.
    if (this.reposChanged()) input.repos = this.reposDraft();
    const rev = this.rev();
    this.saving.set(true);
    this.saveError.set(null);
    try {
      this.seed(await save(input, rev));
      return "saved";
    } catch (error) {
      const failure = classify(error);
      if (failure.kind === "outdated") {
        this.outdated.set(true);
        this.saveError.set(null);
        return "outdated";
      }
      if (failure.kind === "refused" && failure.code === "stale_rev") {
        try {
          this.adoptFresh(await reload());
        } catch (reloadError) {
          if (classify(reloadError).kind === "outdated") {
            this.outdated.set(true);
            this.saveError.set(null);
            return "outdated";
          }
        }
        this.saveError.set("Changed on another device. Review and save again");
        return "stale";
      }
      this.saveError.set(failure.message);
      return "error";
    } finally {
      this.saving.set(false);
    }
  }
}