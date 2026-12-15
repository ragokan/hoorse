import { describe, expect, test } from "nsh/test";
import {
  HISTORY_FILL_PAGE_LIMIT,
  abandonHistoryStartPaginationRequest,
  createHistoryStartPaginationState,
  evaluateHistoryStartPagination,
  historyStartDistance,
  rearmHistoryStartPagination,
  settleHistoryStartPagination,
  type HistoryStartPaginationInput,
} from "./history-start-pagination";

function createArmedHistoryStartPaginationState() {
  return rearmHistoryStartPagination(createHistoryStartPaginationState());
}

const visibleHistoryStart: HistoryStartPaginationInput = {
  distanceFromHistoryStart: 0,
  hasOlderHistory: true,
  isLoadingOlderHistory: false,
  isReady: true,
  isUnderfilled: false,
  progressKey: "epoch-1:20",
};

describe("history start pagination", () => {
  test("waits for user scroll intent before loading", () => {
    const dormant = createHistoryStartPaginationState();
    const evaluated = evaluateHistoryStartPagination(dormant, visibleHistoryStart);

    expect(evaluated).toEqual({ state: dormant, shouldLoad: false });
  });

  test("waits for anchored page geometry before authorizing another page", () => {
    const first = evaluateHistoryStartPagination(
      createArmedHistoryStartPaginationState(),
      visibleHistoryStart,
    );
    const inFlight = evaluateHistoryStartPagination(first.state, {
      ...visibleHistoryStart,
      isLoadingOlderHistory: true,
    });
    const pageApplied = evaluateHistoryStartPagination(inFlight.state, {
      ...visibleHistoryStart,
      isLoadingOlderHistory: true,
      progressKey: "epoch-1:10",
    });

    expect([first.shouldLoad, inFlight.shouldLoad, pageApplied.shouldLoad]).toEqual([
      true,
      false,
      false,
    ]);
    expect(pageApplied.state).toMatchObject({
      status: "settling",
      loadedProgressKey: "epoch-1:10",
    });
  });

  test("loads one page each time anchored geometry leaves and returns to history start", () => {
    const first = evaluateHistoryStartPagination(
      createArmedHistoryStartPaginationState(),
      visibleHistoryStart,
    );
    const pageApplied = evaluateHistoryStartPagination(first.state, {
      ...visibleHistoryStart,
      progressKey: "epoch-1:10",
    });
    const settledAway = settleHistoryStartPagination(pageApplied.state, {
      ...visibleHistoryStart,
      distanceFromHistoryStart: 300,
      progressKey: "epoch-1:10",
    });
    const returned = evaluateHistoryStartPagination(settledAway.state, {
      ...visibleHistoryStart,
      progressKey: "epoch-1:10",
    });

    expect([
      first.shouldLoad,
      pageApplied.shouldLoad,
      settledAway.shouldLoad,
      returned.shouldLoad,
    ]).toEqual([true, false, false, true]);
  });

  test("continues the same loading operation when anchored geometry remains at history start", () => {
    const first = evaluateHistoryStartPagination(
      createArmedHistoryStartPaginationState(),
      visibleHistoryStart,
    );
    const pageApplied = evaluateHistoryStartPagination(first.state, {
      ...visibleHistoryStart,
      progressKey: "epoch-1:10",
    });
    const continued = settleHistoryStartPagination(pageApplied.state, {
      ...visibleHistoryStart,
      progressKey: "epoch-1:10",
    });

    expect(continued.shouldLoad).toBe(true);
    expect(first.state.status).toBe("loading");
    expect(pageApplied.state.status).toBe("settling");
    expect(continued.state.status).toBe("loading");
  });

  test("latches a request that finishes without cursor progress", () => {
    const first = evaluateHistoryStartPagination(
      createArmedHistoryStartPaginationState(),
      visibleHistoryStart,
    );
    const inFlight = evaluateHistoryStartPagination(first.state, {
      ...visibleHistoryStart,
      isLoadingOlderHistory: true,
    });
    const finished = evaluateHistoryStartPagination(inFlight.state, visibleHistoryStart);
    const duplicate = evaluateHistoryStartPagination(finished.state, visibleHistoryStart);
    const away = evaluateHistoryStartPagination(duplicate.state, {
      ...visibleHistoryStart,
      distanceFromHistoryStart: 300,
    });

    expect(finished.state).toMatchObject({ status: "latched" });
    expect([finished.shouldLoad, duplicate.shouldLoad, away.shouldLoad]).toEqual([
      false,
      false,
      false,
    ]);
    expect(away.state).toMatchObject({ status: "ready" });
  });

  test("allows another user attempt after a request finishes without progress", () => {
    const first = evaluateHistoryStartPagination(
      createArmedHistoryStartPaginationState(),
      visibleHistoryStart,
    );
    const inFlight = evaluateHistoryStartPagination(first.state, {
      ...visibleHistoryStart,
      isLoadingOlderHistory: true,
    });
    const failed = evaluateHistoryStartPagination(inFlight.state, visibleHistoryStart);
    const retried = evaluateHistoryStartPagination(
      rearmHistoryStartPagination(failed.state),
      visibleHistoryStart,
    );

    expect(failed.state).toMatchObject({ status: "latched" });
    expect(retried.shouldLoad).toBe(true);
  });

  test("latches an attempt that becomes invalid before entering flight", () => {
    const requested = evaluateHistoryStartPagination(
      createArmedHistoryStartPaginationState(),
      visibleHistoryStart,
    );

    expect(abandonHistoryStartPaginationRequest(requested.state, "epoch-1:20")).toMatchObject({
      status: "latched",
    });
  });

  test("does not mistake repeated edge observations for a finished request", () => {
    const first = evaluateHistoryStartPagination(
      createArmedHistoryStartPaginationState(),
      visibleHistoryStart,
    );
    const repeated = evaluateHistoryStartPagination(first.state, visibleHistoryStart);

    expect(repeated.state).toBe(first.state);
    expect(repeated.shouldLoad).toBe(false);
  });

  test("waits while history loading is unavailable or already active", () => {
    const state = createArmedHistoryStartPaginationState();

    expect([
      evaluateHistoryStartPagination(state, { ...visibleHistoryStart, isReady: false }).shouldLoad,
      evaluateHistoryStartPagination(state, { ...visibleHistoryStart, hasOlderHistory: false })
        .shouldLoad,
      evaluateHistoryStartPagination(state, { ...visibleHistoryStart, isLoadingOlderHistory: true })
        .shouldLoad,
      evaluateHistoryStartPagination(state, { ...visibleHistoryStart, progressKey: null })
        .shouldLoad,
    ]).toEqual([false, false, false, false]);
  });
  describe("filling a short chat", () => {
    const underfilled: HistoryStartPaginationInput = {
      ...visibleHistoryStart,
      isUnderfilled: true,
    };

    // One fill page: the request is seen in flight, its page lands under a new progress key, and
    // the frames after it settle. Returns the settle's decision.
    function fillPage(
      state: ReturnType<typeof createHistoryStartPaginationState>,
      page: number,
      input: Partial<HistoryStartPaginationInput> = {},
    ) {
      const next = { ...underfilled, ...input };
      const landed = evaluateHistoryStartPagination(state, {
        ...next,
        progressKey: `epoch-1:${page}`,
      });
      return settleHistoryStartPagination(landed.state, {
        ...next,
        progressKey: `epoch-1:${page}`,
      });
    }

    test("loads older history without user scrolling while the rows stop short of the viewport", () => {
      const first = evaluateHistoryStartPagination(
        createHistoryStartPaginationState(),
        underfilled,
      );

      expect(first.shouldLoad).toBe(true);
      expect(first.state.status).toBe("loading");
      expect(first.state.fillPagesLeft).toBe(HISTORY_FILL_PAGE_LIMIT - 1);
    });

    test("waits for a ready viewport, older history and an idle request", () => {
      const state = createHistoryStartPaginationState();

      expect([
        evaluateHistoryStartPagination(state, { ...underfilled, isReady: false }).shouldLoad,
        evaluateHistoryStartPagination(state, { ...underfilled, hasOlderHistory: false })
          .shouldLoad,
        evaluateHistoryStartPagination(state, { ...underfilled, isLoadingOlderHistory: true })
          .shouldLoad,
        evaluateHistoryStartPagination(state, { ...underfilled, progressKey: null }).shouldLoad,
      ]).toEqual([false, false, false, false]);
    });

    test("stops once a page fills the viewport and leaves further history to scrolling", () => {
      const first = evaluateHistoryStartPagination(
        createHistoryStartPaginationState(),
        underfilled,
      );
      const filled = fillPage(first.state, 1, { isUnderfilled: false });
      const idle = evaluateHistoryStartPagination(filled.state, {
        ...visibleHistoryStart,
        progressKey: "epoch-1:1",
      });

      expect(filled.shouldLoad).toBe(false);
      expect(filled.state).toMatchObject({ status: "dormant" });
      expect(idle.shouldLoad).toBe(false);
    });

    test("stops at the start of history", () => {
      const first = evaluateHistoryStartPagination(
        createHistoryStartPaginationState(),
        underfilled,
      );
      const exhausted = fillPage(first.state, 1, { hasOlderHistory: false });
      const idle = evaluateHistoryStartPagination(exhausted.state, {
        ...underfilled,
        hasOlderHistory: false,
        progressKey: "epoch-1:1",
      });

      expect(exhausted.shouldLoad).toBe(false);
      expect(idle.shouldLoad).toBe(false);
    });

    test("loads at most the page limit while pages never fill the viewport", () => {
      let transition = evaluateHistoryStartPagination(
        createHistoryStartPaginationState(),
        underfilled,
      );
      let loads = 0;
      while (transition.shouldLoad) {
        loads += 1;
        transition = fillPage(transition.state, loads);
      }
      const idle = evaluateHistoryStartPagination(transition.state, {
        ...underfilled,
        progressKey: `epoch-1:${loads}`,
      });

      expect(loads).toBe(HISTORY_FILL_PAGE_LIMIT);
      expect(idle.shouldLoad).toBe(false);
      const rearmed = evaluateHistoryStartPagination(rearmHistoryStartPagination(transition.state), {
        ...underfilled,
        progressKey: `epoch-1:${loads}`,
      });
      expect(rearmed.shouldLoad).toBe(true);
    });

    test("does not retry a page that finished without progress", () => {
      const first = evaluateHistoryStartPagination(
        createHistoryStartPaginationState(),
        underfilled,
      );
      const inFlight = evaluateHistoryStartPagination(first.state, {
        ...underfilled,
        isLoadingOlderHistory: true,
      });
      const failed = evaluateHistoryStartPagination(inFlight.state, underfilled);
      const again = evaluateHistoryStartPagination(failed.state, underfilled);

      expect(failed.state).toMatchObject({ status: "latched" });
      expect(again.shouldLoad).toBe(false);
    });

    // The reader scrolls to the start while a fill page is in flight. The page that fills the
    // viewport leaves them at the start, so history keeps coming as it would for any scroll there.
    test("keeps loading at the start after a fill the reader asked for during its page", () => {
      const first = evaluateHistoryStartPagination(
        createHistoryStartPaginationState(),
        underfilled,
      );
      const filled = fillPage(rearmHistoryStartPagination(first.state), 1, {
        isUnderfilled: false,
      });

      expect(filled.shouldLoad).toBe(true);
      expect(filled.state).toMatchObject({ status: "loading", fill: false });
    });

    test("keeps loading at the start after a fill the reader asked for before it began", () => {
      const asked = evaluateHistoryStartPagination(
        createArmedHistoryStartPaginationState(),
        underfilled,
      );
      const filled = fillPage(asked.state, 1, { isUnderfilled: false });

      expect(asked.shouldLoad).toBe(true);
      expect(filled.shouldLoad).toBe(true);
    });

    test("waits for a reader who asked to return to the start once their fill pushed it away", () => {
      const first = evaluateHistoryStartPagination(
        createHistoryStartPaginationState(),
        underfilled,
      );
      const filled = fillPage(rearmHistoryStartPagination(first.state), 1, {
        isUnderfilled: false,
        distanceFromHistoryStart: 400,
      });
      const returned = evaluateHistoryStartPagination(filled.state, {
        ...visibleHistoryStart,
        progressKey: "epoch-1:1",
      });

      expect(filled.shouldLoad).toBe(false);
      expect(returned.shouldLoad).toBe(true);
    });

    test("starts a new fill with a full budget once a viewport has filled", () => {
      let transition = evaluateHistoryStartPagination(
        createHistoryStartPaginationState(),
        underfilled,
      );
      transition = fillPage(transition.state, 1);
      transition = fillPage(transition.state, 2, { isUnderfilled: false });
      let loads = 0;
      transition = evaluateHistoryStartPagination(transition.state, {
        ...underfilled,
        progressKey: "epoch-1:late",
      });
      while (transition.shouldLoad) {
        loads += 1;
        transition = fillPage(transition.state, 10 + loads);
      }

      expect(loads).toBe(HISTORY_FILL_PAGE_LIMIT);
    });
  });
});


test("scroll distance is clamped past the start threshold so mid-chat scrolling writes no state", () => {
  expect(historyStartDistance(0)).toBe(0);
  expect(historyStartDistance(96)).toBe(96);
  expect(historyStartDistance(97)).toBe(97);
  expect(historyStartDistance(5000)).toBe(97);
});
