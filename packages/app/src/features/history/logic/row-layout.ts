// How a History row spends its width. The wide row puts
// the folder and title on one line and the project, host, branch and time in fixed columns beside them;
// below a width that keeps the title readable the host column goes first, then the row stacks its title and
// facts on lines of their own. The row's own width decides (between its selection box and its actions),
// not the window's.

export interface HistoryRowLayout {
  name: "stacked" | "wide" | "wide with host";
  stacked: boolean;
  host: boolean;
}

/** The wide row's sizes (ICON_SIZE xs 12 / sm 14, spacing[2] 8, [3] 12, [4] 16). */
export const HISTORY_ROW = {
  /** Past the prefix a repository's worktrees share, such as "hoorse-", to tell them apart. */
  folderMinWidth: 120,
  folderMaxWidth: 320,
  /** The narrowest a wide row's title text gets. */
  titleMinWidth: 140,
  titleGap: 8,
  chevronSize: 12,
  sessionIconSize: 14,
  columnGap: 12,
  metaColumnWidth: 132,
  timeColumnWidth: 72,
  hostColumnWidth: 120,
  hostColumnMargin: 16,
} as const;

const R = HISTORY_ROW;
/** The session icon, its gap and the title at its minimum. */
export const HISTORY_TITLE_LINE_MIN_WIDTH = R.sessionIconSize + R.titleGap + R.titleMinWidth;
/** Project, branch and time with their gaps. */
const COLUMNS = R.metaColumnWidth + R.columnGap + R.metaColumnWidth + R.columnGap + R.timeColumnWidth;
const HOST_COLUMN = R.columnGap + R.hostColumnMargin + R.hostColumnWidth;

/** The narrowest row (between its selection box and its actions) that lays out wide. */
export const HISTORY_WIDE_ROW_MIN_WIDTH =
  R.folderMinWidth + R.titleGap + R.chevronSize + R.titleGap + HISTORY_TITLE_LINE_MIN_WIDTH + COLUMNS;
/** The narrowest wide row that keeps the host column. */
export const HISTORY_HOST_ROW_MIN_WIDTH = HISTORY_WIDE_ROW_MIN_WIDTH + HOST_COLUMN;

const STACKED: HistoryRowLayout = { name: "stacked", stacked: true, host: false };
const WIDE: HistoryRowLayout = { name: "wide", stacked: false, host: false };
const WIDE_WITH_HOST: HistoryRowLayout = { name: "wide with host", stacked: false, host: true };

/** `width` is the row's main area, between its selection box and its actions, inside its padding. */
export function historyRowLayout(width: number, compact: boolean): HistoryRowLayout {
  if (compact || width < HISTORY_WIDE_ROW_MIN_WIDTH) return STACKED;
  return width >= HISTORY_HOST_ROW_MIN_WIDTH ? WIDE_WITH_HOST : WIDE;
}