// Per-timeline view state (which tool calls and groups are open) and the context rows read
// it from. Rows of the virtualized List are recycled cells, so this state is keyed by item id here,
// never kept in a row's own signals.
import { context, signal, type ViewRef } from "nsh";
import type { HostStore, SessionTimeline } from "../../core/index";
import type { MarkedTextLayout } from "./markdown/code-block";
import type { CommandHints } from "./markdown/command-links";
import type { AssistantForkMode } from "./rows/assistant-fork-menu";

/** Find in chat's current occurrence: the message it lives in and its place among the message's matches. */
export interface FindMark {
  itemId: string;
  query: string;
  occurrence: number;
}

/**
 * A disclosure toggle a row asks the stream view to hold in place (agent-stream-disclosure.md):
 * `trigger` is the tapped control's view, `edge` the edge of its row it sits on (a long message's
 * Show more sits under its text: "bottom"), `apply` the state change.
 */
export interface DisclosureHoldRequest {
  trigger: ViewRef;
  edge: "top" | "bottom";
  apply: () => void;
  /**
   * How far down the screen the trigger moves in the same commit as `apply`, when the row
   * knows it before layout (a clipped preview's whole content was already laid out): the
   * stream view scrolls by it with the change, so the trigger holds its place in the first
   * painted frame. Positive moves down.
   */
  shift?: number;
}

/** What the lightbox shows for an image. */
export type LightboxOriginal = { type: "uri"; uri: string } | { type: "failed" } | { type: "too-large" };

/** An image the lightbox shows (a tool image's original or a user message's attachment). */
export interface LightboxImage {
  name?: string;
  /** Its type (`image/png`): the extension a shared copy is named with (`imageFileName`). */
  mime?: string;
  /** The original, or the read of one the host stores (pending until it settles). */
  original: LightboxOriginal | (() => Promise<LightboxOriginal>);
}

export interface LightboxState {
  images: readonly LightboxImage[];
  index: number;
  /** A gallery pages through its images ("i / n", previous and next); a lone attachment does not. */
  gallery: boolean;
}

/** The compact layout's tool call sheet (tool-call-sheet.tsx): the call it follows and how it opened. */
export interface ToolCallSheetState {
  itemId: string;
  /** The snap point it opened at: a running command opens tall (`openingSnap`). */
  snap: number;
  /** False while it slides out; the state clears once it has gone. */
  open: boolean;
}

export function createTimelineViewState() {
  const calls = signal<ReadonlyMap<string, boolean>>(new Map());
  const groups = signal<ReadonlySet<string>>(new Set());
  const virtualGroups = signal<ReadonlySet<string>>(new Set());
  const userMessages = signal<ReadonlySet<string>>(new Set());
  const find = signal<FindMark | null>(null);
  const lightbox = signal<LightboxState | null>(null);
  const toolSheet = signal<ToolCallSheetState | null>(null);
  /** Disclosure holds requested and not yet settled; nested lists pause following the end while one runs. */
  const disclosureHolds = signal(0);
  /** The column width a compact tool-image gallery last measured, 0 before any did. Plain: only read when a gallery mounts. */
  let galleryColumnWidth = 0;
  let markLayoutListener: ((layout: MarkedTextLayout) => void) | null = null;
  let disclosureListener: ((request: DisclosureHoldRequest) => void) | null = null;

  const toggleIn = (set: ReadonlySet<string>, id: string, on: boolean) => {
    if (set.has(id) === on) return set;
    const next = new Set(set);
    if (on) next.add(id);
    else next.delete(id);
    return next;
  };

  return {
    /** Whether a call's details are open (tracked). */
    isCallExpanded: (callId: string) => calls().get(callId) ?? false,
    /** Opening a lone call (`standalone`) also opens the group it hosts once a second call arrives. */
    setCallExpanded(input: { callId: string; expanded: boolean; standalone: boolean }) {
      const next = new Map(calls());
      next.set(input.callId, input.expanded);
      calls.set(next);
      if (input.standalone) {
        groups.set(toggleIn(groups(), input.callId, input.expanded));
        virtualGroups.set(toggleIn(virtualGroups(), input.callId, false));
      }
    },
    /** The open tool call groups, by their first call's id (tracked). */
    expandedGroups: () => groups(),
    /** Whether an open group was opened with enough calls to use its virtualized inline list (tracked). */
    isGroupVirtual: (groupId: string) => virtualGroups().has(groupId),
    setGroupExpanded: (groupId: string, expanded: boolean, large: boolean) => {
      groups.set(toggleIn(groups(), groupId, expanded));
      virtualGroups.set(toggleIn(virtualGroups(), groupId, expanded && large));
    },
    /** Long user messages shown whole ("Show more"). */
    isUserMessageExpanded: (itemId: string) => userMessages().has(itemId),
    toggleUserMessage: (itemId: string) => userMessages.set(toggleIn(userMessages(), itemId, !userMessages().has(itemId))),
    /** Find in chat's highlighted occurrence (tracked); its message lifts its render cap (`ChatFindExpansion`). */
    findMark: () => find(),
    setFindMark: (mark: FindMark | null) => find.set(mark),
    /**
     * A text drawing Find's mark (a prompt, a code block) laid out: the stream view scrolls the mark's lines
     * into view (`revealTextRange`). One mark shows at a time, so it needs no item id.
     */
    reportFindMarkLayout: (layout: MarkedTextLayout) => markLayoutListener?.(layout),
    /** Listens to `reportFindMarkLayout` (the stream view); returns the removal. */
    onFindMarkLayout(listener: (layout: MarkedTextLayout) => void) {
      markLayoutListener = listener;
      return () => {
        if (markLayoutListener === listener) markLayoutListener = null;
      };
    },
    /**
     * Runs a disclosure toggle through the stream view's hold (the trigger keeps its screen
     * position), or applies it directly when no stream view listens (a card outside a chat).
     */
    requestDisclosureHold: (request: DisclosureHoldRequest) => {
      if (!disclosureListener) {
        request.apply();
        return;
      }
      disclosureHolds.update((count) => count + 1);
      disclosureListener(request);
    },
    /** The hold has applied and corrected (the stream view); lists follow the end again. */
    endDisclosureHold: () => disclosureHolds.update((count) => Math.max(0, count - 1)),
    /** Whether a disclosure hold is in flight (tracked): a virtualized group keeps its place instead of following its end. */
    disclosureHolding: () => disclosureHolds() > 0,
    /** Listens to `requestDisclosureHold` (the stream view); returns the removal. */
    onDisclosureHold(listener: (request: DisclosureHoldRequest) => void) {
      disclosureListener = listener;
      return () => {
        if (disclosureListener === listener) disclosureListener = null;
      };
    },
    /** The open image lightbox (tracked). */
    lightbox: () => lightbox(),
    openLightbox: (images: readonly LightboxImage[], index: number, gallery = true) => lightbox.set({ images, index, gallery }),
    /** Pages the gallery (clamped, as `GalleryViewer`'s navigate). */
    navigateLightbox: (direction: -1 | 1) => {
      const current = lightbox();
      if (!current?.gallery) return;
      const index = Math.min(current.images.length - 1, Math.max(0, current.index + direction));
      if (index !== current.index) lightbox.set({ ...current, index });
    },
    closeLightbox: () => lightbox.set(null),
    /** The column width the last compact gallery measured (not tracked): a gallery mounted later sizes its tiles from it in its first layout. */
    galleryColumnWidth: () => galleryColumnWidth,
    setGalleryColumnWidth: (width: number) => {
      galleryColumnWidth = width;
    },
    /** The compact tool call sheet (tracked). */
    toolSheet: () => toolSheet(),
    openToolCall: (itemId: string, snap: number) => toolSheet.set({ itemId, snap, open: true }),
    closeToolCall: () => {
      const current = toolSheet();
      if (current?.open) toolSheet.set({ ...current, open: false });
    },
    /** The sheet has gone. */
    clearToolCall: () => toolSheet.set(null),
  };
}

export type TimelineViewState = ReturnType<typeof createTimelineViewState>;

/** An Attention item as its transcript block shows it: open (the buttons only where the user may use them), or resolved. */
export type AttentionStatus =
  | { kind: "open"; respond: boolean }
  | { kind: "resolved"; outcome?: { kind: "resolved" } | { kind: "answered"; text: string } };

/** The Attention blocks' controls, which the session's Work model provides (the timeline never imports the Work card). */
export interface AttentionControls {
  /** The state of the item a `needs_user` call filed, by its id; undefined while it can't be told (a subagent, a session not read yet). */
  status: (needID: string) => AttentionStatus | undefined;
  /** Resolves the item. */
  resolve: (needID: string, title: string) => Promise<void>;
  /** Sends the user's answer to the session, then resolves the item; a rejection leaves it open. */
  answer: (needID: string, title: string, text: string) => Promise<void>;
}

export interface TimelineEnvironment {
  host: HostStore;
  timeline: SessionTimeline;
  view: TimelineViewState;
  /** The session's folder (tool paths are shown relative to it). */
  cwd: () => string | undefined;
  /** Whether replies and actions may be sent (false for an archived or offline session). */
  writable: () => boolean;
  /** The Attention blocks' buttons and resolved state; without it a block is read-only. */
  attention?: AttentionControls;
  /**
   * Opens a path of a tool call or a Markdown link (a file in the Files panel, at `lines` when a link names them; a
   * folder revealed), if the shell offers it. `path` is as written: relative to the folder, absolute, or under `~`.
   */
  openFile?: (path: string, lines?: { lineStart?: number; lineEnd?: number }) => void;
  /** Opens another session (a sub-agent, a sender). */
  openSession?: (sessionID: string) => void;
  /**
   * The session's `/command` and `$skill` hints (agent-commands `AgentCommandsProvider`): null while its chat can't
   * write. A reply links each it names and a press inserts it into the composer.
    */
  commandHints?: () => CommandHints | null;
  /**
   * The user message's rewind: rewinds to the delivered prompt
   * `messageID` (`files`: conversation and files). Undefined while the session takes no writes or a turn runs,
   * which hides the rewind menu.
   */
  rewind?: () => ((messageID: string, files: boolean) => Promise<void>) | undefined;
  /**
   * The turn footer's fork (`forkAssistantTurn`) through the reply `boundaryMessageId`: `native` forks the
   * session, `transcript` opens a new-session draft with the conversation attached. Undefined hides the fork menu.
   */
  forkTurn?: () => ((boundaryMessageId: string, mode: AssistantForkMode) => Promise<void>) | undefined;
  /** A session action is running (`isRewindPending`, `isForkPending`): the menus lock. */
  actionPending?: () => boolean;
}

/** Provided by `AgentStreamView`; rows read it in their body. */
export const TimelineContext = context<TimelineEnvironment | null>(null);

export function useTimeline(): TimelineEnvironment {
  const env = TimelineContext();
  if (!env) throw new Error("A timeline row was rendered outside AgentStreamView.");
  return env;
}

/** The timeline environment when there is one (cards can render on their own in tests). */
export function useOptionalTimeline(): TimelineEnvironment | null {
  return TimelineContext();
}