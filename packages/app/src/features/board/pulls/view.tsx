// The pull request pipeline (PLAN-v2 §1.6): the Board's repositories' open pull requests by stage. Wide, a grid of
// repositories by stage (grid.tsx); on the phone, stage chips over one list (phone.tsx). Everyone · Mine · Review
// requested is a device pref (`pullsFilter`). Reads `board.pulls` once when it shows, every BOARD.pollMs while it
// shows, and on Refresh.
import { cleanup, computed, effect, signal, untracked, View, type JSX } from "nsh";
import { BOARD, type BoardPullsResponse } from "@hoorse/protocol/board";
import { appDataActive, navigate, pollWhileAppDataActive, usePageShown } from "../../../app";
import { useCore } from "../../../core";
import { hostLabel } from "../../hosts";
import { Alert, BookTextProvider, Button, SegmentedControl, Spinner, UiText, type SegmentedOption } from "../../../ui";
import { BOARD_OUTDATED, boardApi, boardFailure, boardGhNote, type BoardFailure } from "../api";
import { filterPulls } from "../filters/apply";
import { BoardNothingMatches } from "../filters/empty";
import { boardFilter } from "../filters/state";
import { boardPrefs, updateBoardPrefs, type BoardPrefs } from "../prefs";
import { boardRefreshes, rereadWhileStale, setPullsRepoCount } from "../store";
import { PullsGrid } from "./grid";
import { filterCounts, pipelineRows, stageCounts, type PullsFilter } from "./model";
import { PullsPhone } from "./phone";

function FilterBar(props: { compact: boolean; counts: Record<PullsFilter, number> }): JSX.Element {
  const options = (): SegmentedOption<PullsFilter>[] => [
    { value: "everyone", label: "Everyone", testID: "pulls-filter-everyone" },
    { value: "mine", label: "Mine", testID: "pulls-filter-mine" },
    { value: "requested", label: `Review requested ${props.counts.requested}`, testID: "pulls-filter-requested" },
  ];
  return (
    <View class={props.compact ? "px-3 pt-2" : "px-5 pt-3 pb-2"} testID="pulls-toolbar">
      <SegmentedControl
        size={props.compact ? "md" : "sm"}
        options={options()}
        value={boardPrefs().pullsFilter}
        onChange={(next: BoardPrefs["pullsFilter"]) => updateBoardPrefs({ pullsFilter: next })}
        testID="pulls-filter"
      />
    </View>
  );
}

const pullCount = (answer: BoardPullsResponse | null): number => answer?.repos.reduce((sum, repo) => sum + repo.pulls.length, 0) ?? 0;

export function PullsView(props: { hostId: string; compact: boolean; onOpenItem?: (ref: string) => void }): JSX.Element {
  const core = useCore();
  const shown = usePageShown();
  const response = signal<BoardPullsResponse | null>(null);
  const failure = signal<BoardFailure | null>(null);
  let controller: AbortController | null = null;
  let generation = 0;

  const hostName = () => {
    const host = core.host(props.hostId);
    return host ? hostLabel(host) : props.hostId;
  };
  const active = () => appDataActive() && shown() && (core.host(props.hostId)?.connected() ?? false);

  const refresh = () => {
    const host = core.host(props.hostId);
    if (!host) return;
    controller?.abort();
    const own = new AbortController();
    controller = own;
    const ticket = ++generation;
    boardApi(host)
      .pulls(own.signal)
      .then((next) => {
        if (ticket !== generation) return;
        untracked(() => {
          response.set(next);
          failure.set(null);
        });
        setPullsRepoCount(props.hostId, next.repos.length);
      })
      .catch((error) => {
        if (ticket !== generation || own.signal.aborted) return;
        untracked(() => failure.set(boardFailure(error)));
      });
  };

  // Once on open, every BOARD.pollMs while it shows, and at once when it shows again after longer.
  pollWhileAppDataActive(() => untracked(refresh), BOARD.pollMs, { when: active });
  // The host's kept reading (after a restart) is read again in seconds, not at the next poll.
  rereadWhileStale(response, () => untracked(refresh), active);
  let refreshes = untracked(boardRefreshes);
  effect(() => {
    const next = boardRefreshes();
    if (next === refreshes) return;
    refreshes = next;
    untracked(refresh);
  });
  cleanup(() => controller?.abort());

  // Search (slice F) narrows each repository's pulls on the device, before the filter and the stages.
  const searched = computed((): BoardPullsResponse | null => {
    const current = response();
    if (!current || current.gh !== "ok") return null;
    const text = boardFilter("pulls").text ?? "";
    return { ...current, repos: current.repos.map((repo) => ({ ...repo, pulls: [...filterPulls(repo.pulls, text)] })) };
  });
  // A search that leaves none of the pulls there were says so, in place of a grid of empty rows.
  const nothingMatches = () => pullCount(searched()) === 0 && pullCount(response()) > 0;
  const rows = computed(() => {
    const current = searched();
    return current ? pipelineRows(current, boardPrefs().pullsFilter) : [];
  });
  const counts = computed(() => stageCounts(rows()));
  const filters = computed(() => {
    const current = searched();
    return current ? filterCounts(current) : { everyone: 0, mine: 0, requested: 0 };
  });
  const open = (ref: string) => {
    if (props.onOpenItem) props.onOpenItem(ref);
    else navigate({ kind: "board", view: "pulls", item: ref });
  };

  const outdated = () => !response() && failure()?.kind === "outdated";
  const failureState = () => {
    const current = failure();
    if (response() || !current || current.kind === "outdated") return null;
    return current;
  };
  const ghNote = () => {
    const current = response();
    return current && current.gh !== "ok" ? boardGhNote(current.gh, hostName()) : null;
  };
  const readError = () => {
    const current = searched();
    return current && current.repos.length === 0 && current.error ? current.error : null;
  };

  return (
    <BookTextProvider>
      <View class="min-h-0 flex-1 flex-col bg-surface0" testID={props.compact ? "board-pulls-compact" : "board-pulls"}>
        <If when={!response() && !failure()}>
          <View class="flex-1 items-center justify-center" testID="pulls-loading">
            <Spinner />
          </View>
        </If>
        <If when={outdated()}>
          <View class="flex-1 items-center justify-center p-4" testID="pulls-outdated">
            <UiText size="base" color="foreground-muted" class="text-center">
              {BOARD_OUTDATED}
            </UiText>
          </View>
        </If>
        <If when={failureState()}>
          {(value) => (
            <View class="gap-3 p-4" testID="pulls-error">
              <Alert variant="error" description={value().message} />
              <View class="flex-row">
                <Button variant="outline" size="sm" onPress={refresh}>
                  Retry
                </Button>
              </View>
            </View>
          )}
        </If>
        <If when={ghNote()}>
          {(note) => (
            <View class="flex-1 items-center justify-center p-4" testID="pulls-gh-note">
              <UiText size="base" color="foreground-muted" class="text-center">
                {note()}
              </UiText>
            </View>
          )}
        </If>
        <If when={searched()}>
          {(data) => (
            <>
              <FilterBar compact={props.compact} counts={filters()} />
              <If when={readError()}>
                {(message) => (
                  <View class="px-5 pt-2" testID="pulls-read-error">
                    <Alert variant="warning" title="Couldn't read the pull requests" description={message()} />
                  </View>
                )}
              </If>
              <If when={data().repos.length === 0 && !readError()}>
                <View class="px-6 pt-6" testID="pulls-empty">
                  <UiText size="sm" color="foreground-muted">
                    No repositories yet. Add one in Sources.
                  </UiText>
                </View>
              </If>
              <If when={data().repos.length > 0}>
                <If when={!nothingMatches()} else={<BoardNothingMatches view="pulls" />}>
                  <If when={props.compact} else={<PullsGrid rows={rows()} counts={counts()} login={data().login} onOpen={open} />}>
                    <PullsPhone rows={rows()} counts={counts()} login={data().login} onOpen={open} />
                  </If>
                </If>
              </If>
            </>
          )}
        </If>
      </View>
    </BookTextProvider>
  );
}