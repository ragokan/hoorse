// The selection bar (count, Select all, Clear, Unarchive / Delete, progress with Stop) and the
// report of what did not finish.
import { View } from "nsh";
import { createFocusRegion, FocusRegionView, isCompact, type FocusRegion } from "../../../app";
import type { SessionNode } from "../../../core";
import { Alert, Button, UiText } from "../../../ui";
import type { HistoryBulk } from "../bulk";
import { bulkVerb, type BulkAction } from "../logic/bulk-actions";

const doing: Record<BulkAction, string> = { delete: "Deleting", unarchive: "Unarchiving" };

export function HistoryBulkBar(props: {
  selected: readonly SessionNode[];
  /** Everything the filters match, which Select all would reach. */
  matching: number;
  canSelectAll: boolean;
  onSelectAll: () => void;
  onClear: () => void;
  bulk: HistoryBulk;
  /**
   * Called as an action starts, before its buttons give way to the progress and a confirmation opens:
   * History takes the focus they held (sessions-screen.tsx: "Hand it to the list first").
   */
  onKeepFocus?: (controls?: readonly FocusRegion[]) => void;
}) {
  // The bar's buttons as keep controls (list-focus.web.ts): starting an action hands the focus
  // to the list only while one of them holds it; search reached meanwhile keeps it.
  const bulkControls = createFocusRegion();
  const start = (action: "unarchive" | "delete") => {
    props.onKeepFocus?.([bulkControls]);
    void props.bulk.run(action);
  };
  const idle = () => props.bulk.phase() === null;
  return (
    <View class="mx-3 md:mx-6 mt-2 gap-2 rounded-lg border border-border-over-page bg-surface1 p-2" testID="history-bulk-bar">
      <View class="flex-row items-center gap-2">
        <UiText size="base" testID="history-selection-count">
          {`${props.selected.length} selected`}
        </UiText>
        <If when={props.selected.length < props.matching}>
          <Button size="sm" variant="ghost" disabled={!props.canSelectAll || !idle()} onPress={props.onSelectAll} testID="history-select-all">
            {`Select all ${props.matching}`}
          </Button>
        </If>
        <View class="flex-1" />
        <Button size="sm" variant="ghost" disabled={!idle()} onPress={props.onClear} testID="history-selection-clear">
          {isCompact() ? "Cancel" : "Clear"}
        </Button>
      </View>
      <If
        when={props.bulk.phase()}
        else={
          <FocusRegionView region={bulkControls} stop={false} class="flex-row flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              leftIcon="archive-restore"
              disabled={props.selected.length === 0}
              onPress={() => start("unarchive")}
              testID="history-bulk-unarchive"
            >
              {`Unarchive ${props.selected.length}`}
            </Button>
            <Button
              size="sm"
              variant="destructive"
              leftIcon="trash"
              disabled={props.selected.length === 0}
              onPress={() => start("delete")}
              testID="history-bulk-delete"
            >
              {`Delete ${props.selected.length}`}
            </Button>
          </FocusRegionView>
        }
      >
        {(phase) => (
          <View class="flex-row items-center gap-3" testID="history-bulk-progress">
            <UiText size="base" color="foreground-muted" class="shrink">
              {phase().stage === "checking"
                ? `Checking ${phase().total} ${phase().total === 1 ? "session" : "sessions"}…`
                : `${doing[phase().action]} ${phase().done} of ${phase().total}…`}
            </UiText>
            <Button size="sm" variant="outline" onPress={props.bulk.stop} testID="history-bulk-stop">
              Stop
            </Button>
          </View>
        )}
      </If>
    </View>
  );
}

/** What a bulk action did not finish, until dismissed (beside the bar, which goes with the selection). */
export function HistoryBulkReport(props: { bulk: HistoryBulk }) {
  return (
    <If when={props.bulk.report()}>
      {(report) => {
        const failed = () => report().failed.length;
        const shown = () => report().failed.slice(0, 5);
        return (
          <View class="mx-3 md:mx-6 mt-2">
            <Alert
              testID="history-bulk-report"
              variant={failed() ? "error" : "warning"}
              size="sm"
              title={
                failed()
                  ? `Could not ${bulkVerb(report().action)} ${failed()} of ${report().total} ${report().total === 1 ? "session" : "sessions"}`
                  : `${report().succeeded.length} of ${report().total} done`
              }
              description={
                <View class="gap-0.5">
                  <UiText size="sm" color="foreground-muted" testID="history-bulk-report-summary">
                    {`${report().succeeded.length} succeeded${failed() ? `, ${failed()} failed` : ""}${report().skipped.length ? `, ${report().skipped.length} skipped` : ""}${report().stopped ? ". Stopped before the rest." : "."}`}
                  </UiText>
                  <Each of={shown()} key={(entry) => entry.key}>
                    {(entry) => (
                      <UiText size="sm" color="foreground-muted" numberOfLines={2}>
                        {`${entry().title}: ${entry().message}`}
                      </UiText>
                    )}
                  </Each>
                  <If when={failed() > shown().length}>
                    <UiText size="sm" color="foreground-muted">{`and ${failed() - shown().length} more`}</UiText>
                  </If>
                  <Each of={report().skipped.slice(0, 3)} key={(entry) => entry.key}>
                    {(entry) => (
                      <UiText size="sm" color="foreground-muted" numberOfLines={2}>
                        {`${entry().title}: ${entry().reason}`}
                      </UiText>
                    )}
                  </Each>
                </View>
              }
            >
              <If when={failed()}>
                <Button size="xs" variant="outline" onPress={props.bulk.retryFailed} testID="history-bulk-retry">
                  Retry failed
                </Button>
              </If>
              <Button size="xs" variant="ghost" onPress={props.bulk.dismiss} testID="history-bulk-dismiss">
                Dismiss
              </Button>
            </Alert>
          </View>
        );
      }}
    </If>
  );
}
