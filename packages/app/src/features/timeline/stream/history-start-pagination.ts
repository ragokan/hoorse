// History-start pagination: when to load older pages, including the underfilled-chat fill that
// loads on its own while the rows stop short of the viewport (a folded running turn in a short
// chat cannot be scrolled to its start, so nothing would ever ask).
const HISTORY_START_THRESHOLD_PX = 96;
// Older pages one fill loads on its own. Folded turns can leave a chat too short to scroll, so
// nothing would ask for history. A fill bounds that request; a chat whose pages hold nothing
// visible must not drain its history. Scrolling to the start of the chat continues from there.
export const HISTORY_FILL_PAGE_LIMIT = 5;

/** The scroll distance pagination decides on: anything past the start threshold is the same "not at start". */
export function historyStartDistance(offsetY: number): number {
  return offsetY <= HISTORY_START_THRESHOLD_PX ? offsetY : HISTORY_START_THRESHOLD_PX + 1;
}

// `asked`: the reader scrolled to the start for older history before or during this operation.
// A fill they asked for hands over to scrolling once the viewport fills; ending it as dormant
// would leave them at the start with nothing loading.
type HistoryStartPaginationPhase =
  | { status: "dormant" }
  | { status: "ready" }
  | {
      status: "loading";
      requestedProgressKey: string;
      requestObserved: boolean;
      fill: boolean;
      asked: boolean;
    }
  | { status: "settling"; loadedProgressKey: string; fill: boolean; asked: boolean }
  | { status: "latched" };

/** `fillPagesLeft` is the budget of automatic pages the current fill may still load. */
export type HistoryStartPaginationState = HistoryStartPaginationPhase & { fillPagesLeft: number };

export interface HistoryStartPaginationInput {
  distanceFromHistoryStart: number;
  hasOlderHistory: boolean;
  isLoadingOlderHistory: boolean;
  isReady: boolean;
  /** The rows stop short of the viewport, so there is nothing to scroll toward older history. */
  isUnderfilled: boolean;
  progressKey: string | null;
}

export interface HistoryStartPaginationTransition {
  state: HistoryStartPaginationState;
  shouldLoad: boolean;
}

export function createHistoryStartPaginationState(): HistoryStartPaginationState {
  return { status: "dormant", fillPagesLeft: HISTORY_FILL_PAGE_LIMIT };
}

function enter(
  state: HistoryStartPaginationState,
  phase: HistoryStartPaginationPhase,
  fillPagesLeft = state.fillPagesLeft,
): HistoryStartPaginationState {
  return { ...phase, fillPagesLeft };
}

function canLoad(input: HistoryStartPaginationInput): input is HistoryStartPaginationInput & {
  progressKey: string;
} {
  return (
    input.isReady &&
    input.hasOlderHistory &&
    !input.isLoadingOlderHistory &&
    input.progressKey !== null
  );
}

function startLoad(
  state: HistoryStartPaginationState,
  input: HistoryStartPaginationInput & { progressKey: string },
  fill: boolean,
  asked: boolean,
): HistoryStartPaginationTransition {
  const next = enter(
    state,
    { status: "loading", requestedProgressKey: input.progressKey, requestObserved: false, fill, asked },
    fill ? Math.max(0, state.fillPagesLeft - 1) : state.fillPagesLeft,
  );
  return { state: next, shouldLoad: true };
}

/** A user's scroll to the start asks for history again, with a new fill budget. */
export function rearmHistoryStartPagination(
  state: HistoryStartPaginationState,
): HistoryStartPaginationState {
  if (state.status === "dormant" || state.status === "latched") {
    return enter(state, { status: "ready" }, HISTORY_FILL_PAGE_LIMIT);
  }
  // A fill already in flight carries the request.
  if ((state.status === "loading" || state.status === "settling") && !state.asked) {
    return { ...state, asked: true };
  }
  return state;
}

export function abandonHistoryStartPaginationRequest(
  state: HistoryStartPaginationState,
  requestedProgressKey: string,
): HistoryStartPaginationState {
  if (
    state.status !== "loading" ||
    state.requestObserved ||
    state.requestedProgressKey !== requestedProgressKey
  ) {
    return state;
  }
  return enter(state, { status: "latched" });
}

function evaluateLoadingHistoryStart(
  state: Extract<HistoryStartPaginationState, { status: "loading" }>,
  input: HistoryStartPaginationInput,
): HistoryStartPaginationTransition {
  if (input.progressKey !== null && input.progressKey !== state.requestedProgressKey) {
    return {
      state: enter(
        state,
        {
          status: "settling",
          loadedProgressKey: input.progressKey,
          fill: state.fill,
          asked: state.asked,
        },
      ),
      shouldLoad: false,
    };
  }
  if (input.isLoadingOlderHistory && !state.requestObserved) {
    return { state: { ...state, requestObserved: true }, shouldLoad: false };
  }
  if (!input.isLoadingOlderHistory && !input.hasOlderHistory) {
    return { state: enter(state, { status: "latched" }), shouldLoad: false };
  }
  if (
    state.requestObserved &&
    !input.isLoadingOlderHistory &&
    input.progressKey === state.requestedProgressKey
  ) {
    return { state: enter(state, { status: "latched" }), shouldLoad: false };
  }
  return { state, shouldLoad: false };
}

export function evaluateHistoryStartPagination(
  state: HistoryStartPaginationState,
  input: HistoryStartPaginationInput,
): HistoryStartPaginationTransition {
  if (state.status === "loading") {
    return evaluateLoadingHistoryStart(state, input);
  }
  if (state.status === "settling") {
    return { state, shouldLoad: false };
  }

  // A latched fill stays down until the user scrolls: its page failed or made no progress.
  if (
    (state.status === "dormant" || state.status === "ready") &&
    input.isUnderfilled &&
    state.fillPagesLeft > 0 &&
    canLoad(input)
  ) {
    return startLoad(state, input, true, state.status === "ready");
  }
  if (state.status === "dormant") {
    return { state, shouldLoad: false };
  }

  const isAtHistoryStart = input.distanceFromHistoryStart <= HISTORY_START_THRESHOLD_PX;
  if (!isAtHistoryStart) {
    return state.status === "ready"
      ? { state, shouldLoad: false }
      : { state: enter(state, { status: "ready" }), shouldLoad: false };
  }
  if (state.status === "latched" || !canLoad(input)) {
    return { state, shouldLoad: false };
  }
  return startLoad(state, input, false, true);
}

export function settleHistoryStartPagination(
  state: HistoryStartPaginationState,
  input: HistoryStartPaginationInput,
): HistoryStartPaginationTransition {
  if (state.status !== "settling") {
    return { state, shouldLoad: false };
  }
  if (state.fill) {
    // The fill goes on while the rows stay short. Ending it hands history back to scrolling;
    // a full viewport also restores the budget for the next time the chat runs short.
    if (input.isUnderfilled && state.fillPagesLeft > 0 && canLoad(input)) {
      return startLoad(state, input, true, state.asked);
    }
    // A reader who asked for this fill keeps loading while they stay at the start, as a scroll
    // to the start does.
    if (state.asked && !input.isUnderfilled) {
      return settleHistoryStartPagination(
        { ...state, fill: false, fillPagesLeft: HISTORY_FILL_PAGE_LIMIT },
        input,
      );
    }
    return {
      state: enter(
        state,
        { status: "dormant" },
        input.isUnderfilled ? state.fillPagesLeft : HISTORY_FILL_PAGE_LIMIT,
      ),
      shouldLoad: false,
    };
  }
  const isAtHistoryStart = input.distanceFromHistoryStart <= HISTORY_START_THRESHOLD_PX;
  if (!isAtHistoryStart || !canLoad(input)) {
    return {
      state: enter(state, isAtHistoryStart ? { status: "latched" } : { status: "ready" }),
      shouldLoad: false,
    };
  }
  return startLoad(state, input, false, true);
}
