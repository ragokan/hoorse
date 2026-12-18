// The Board's device settings (PLAN §1.8, PLAN-v2 §1.12): the Project view's Mine filter and layout, this device's alerts, and the folder each repository last started a session in. The sources themselves live on the host (`board.sources.*`).
import { signal, untracked, type Accessor } from "nsh";
import { readJson, writeJson } from "../../app/storage";

export const BOARD_PREFS_KEY = "@hoorse:board";

export interface BoardPrefs {
  /** The Project view's people filter: Mine (true), Team (false) or Not assigned ("unassigned"). */
  mineOnly: boolean | "unassigned";
  /** `<hostId> <owner/repo>` → the folder Start session last used for it. */
  startFolders: Record<string, string>;
  /** The Project view as Status columns or as the Table. */
  projectLayout: "board" | "table";
  /** This device gets the Board's alerts. */
  notify: boolean;
}

export const DEFAULT_BOARD_PREFS: BoardPrefs = {
  mineOnly: false,
  startFolders: {},
  projectLayout: "board",
  notify: true,
};

/** The `startFolders` key of a host and a lower-cased `owner/repo`. */
export function startFolderKey(hostId: string, repo: string): string {
  return `${hostId} ${repo.toLowerCase()}`;
}

export function parseBoardPrefs(value: unknown): BoardPrefs {
  if (!value || typeof value !== "object") return DEFAULT_BOARD_PREFS;
  const raw = value as Record<string, unknown>;
  const startFolders: Record<string, string> = {};
  if (raw.startFolders && typeof raw.startFolders === "object")
    for (const [key, folder] of Object.entries(raw.startFolders as Record<string, unknown>))
      if (typeof folder === "string" && folder) startFolders[key] = folder;
  return {
    mineOnly: raw.mineOnly === true || raw.mineOnly === "unassigned" ? raw.mineOnly : false,
    startFolders,
    projectLayout: raw.projectLayout === "table" ? "table" : "board",
    notify: raw.notify !== false,
  };
}

const prefs = signal<BoardPrefs>(DEFAULT_BOARD_PREFS);
/** Patches made before the stored record loaded: they win over it. */
let early: Partial<BoardPrefs> | null = {};
let loading: Promise<void> | null = null;

function load(): Promise<void> {
  loading ??= readJson(BOARD_PREFS_KEY).then((stored) => {
    const patch = early ?? {};
    early = null;
    prefs.set({ ...parseBoardPrefs(stored), ...patch });
    // A reader host picked in an earlier Beta is ignored (the Board has one reader) and dropped from the record.
    if (stored && typeof stored === "object" && "readerHostId" in stored) void writeJson(BOARD_PREFS_KEY, untracked(prefs));
  });
  return loading;
}

/** The device's Board settings (tracked); the first read starts loading the stored record. */
export const boardPrefs: Accessor<BoardPrefs> = () => {
  if (!loading) untracked(() => void load());
  return prefs();
};

export function updateBoardPrefs(patch: Partial<BoardPrefs>): void {
  const next = { ...untracked(prefs), ...patch };
  prefs.set(next);
  if (early) {
    early = { ...early, ...patch };
    void load().then(() => writeJson(BOARD_PREFS_KEY, untracked(prefs)));
    return;
  }
  void writeJson(BOARD_PREFS_KEY, next);
}