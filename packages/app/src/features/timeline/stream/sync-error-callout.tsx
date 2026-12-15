// TimelineSyncErrorCallout (panels/agent-panel.tsx), shown by the stream (opencode-session-stream.tsx) while the
// session's older-page read has failed (`historyPagination(id).error`, Core's `SessionTimeline.olderError`).
import { View } from "nsh";
import { Button, UiText } from "../../../ui";

/**
 * "Couldn't refresh session history." with a Retry, under the stream in the content column (styles.ts
 * `timelineSyncCalloutRail`: full width, padding 16 at the sides and 8 above; the callout a centered row, gap 12,
 * `surface1`, a 1 px `statusDanger` border, radius 16, padding 16×8; the text `foregroundMuted` at base size).
 * Retry reads "Retrying…" and is disabled while an older page is read.
 */
export function TimelineSyncErrorCallout(props: { retrying: boolean; onRetry: () => void }) {
  return (
    <View class="w-full items-center px-4 pt-2">
      <View class="w-full max-w-(--dock-max-width)">
        <View
          class="flex-row items-center justify-center gap-3 rounded-2xl border border-destructive/22 bg-surface1 px-4 py-2"
          testID="agent-timeline-sync-error"
        >
          <UiText size="base" color="foreground-muted">
            Couldn't refresh session history.
          </UiText>
          <Button size="sm" variant="secondary" onPress={props.onRetry} disabled={props.retrying} testID="agent-timeline-sync-retry">
            {props.retrying ? "Retrying…" : "Retry"}
          </Button>
        </View>
      </View>
    </View>
  );
}
