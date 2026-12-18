// The Board's device settings (PLAN §1.8, PLAN-v2 §1.12): which host reads GitHub, the view, the Project view's Mine
// filter and layout, the Sessions and Pull requests views' filters, this device's alerts and sidebar section, and the
// folder each repository last started a session in. The sources themselves live on the host (`board.sources.*`).
import { signal, untracked, type Accessor } from "nsh";
import { isBoardView, type BoardView } from "../../app/navigation/routes";
import { readJson, writeJson } from "../../app/storage";

export const BOARD_PREFS_KEY = "@hoorse:board";

export interface BoardPrefs {
  /** The host whose gh reads the Board; absent: the local host if it's saved and connected, else the first connected one. */
  readerHostId?: string;
  view: BoardView;
  /** The Project view's Mine filter (Team when false). */
  mineOnly: boolean;
  /** `<hostId> <owner/repo>` → the folder Start session last used for it. */
  startFolders: Record<string, string>;
  /** The Project view as Status columns or as the Table. */
  projectLayout: "board" | "table";
  /** The Sessions board shows idle sessions that link nothing. */
  showUnlinked: boolean;
  /** The Pull requests view's filter. */
  pullsFilter: "everyone" | "mine" | "requested";
  /** This device gets the Board's alerts. */
  notify: boolean;
  /** The sidebar shows the Board's section. */
  sidebarSection: boolean;
}

export const DEFAULT_BOARD_PREFS: BoardPrefs = {
  view: "mine",
  mineOnly: false,
  startFolders: {},
  projectLayout: "board",
  showUnlinked: false,
  pullsFilter: "everyone",
  notify: true,
  sidebarSection: true,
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
    ...(typeof raw.readerHostId === "string" && raw.readerHostId ? { readerHostId: raw.readerHostId } : {}),
    view: isBoardView(raw.view) ? raw.view : "mine",
    mineOnly: raw.mineOnly === true,
    startFolders,
    projectLayout: raw.projectLayout === "table" ? "table" : "board",
    showUnlinked: raw.showUnlinked === true,
    pullsFilter: raw.pullsFilter === "mine" || raw.pullsFilter === "requested" ? raw.pullsFilter : "everyone",
    notify: raw.notify !== false,
    sidebarSection: raw.sidebarSection !== false,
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