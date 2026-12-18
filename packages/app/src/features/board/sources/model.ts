// The Sources form's model (docs/forms.md): the host-stored sources draft (one project, Your items), the project
// field's normalization and validation, and the rev-checked save. One model per opening.
import { signal } from "nsh";
import type { BoardMineResponse, BoardProjectResponse, BoardSourcesInput, BoardSourcesResponse } from "@hoorse/protocol/board";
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
    const mine = this.mine();
    const base = this.baseMine();
    return MINE_KEYS.some((key) => mine[key] !== base[key]);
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