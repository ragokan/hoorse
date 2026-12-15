// Dev entry for the chat's sync toast alone (states.tsx `TimelineSyncStatus`), as the source's
// timeline/sync-status.browser.test.tsx renders it: each button sets the sync state it names.
//   nsh test src/features/session/dev/sync-status.test.tsx
import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import type { TimelineSyncState } from "../../../core/model/sync-status";
import { AppearanceProvider } from "../../../ui/appearance";
import { TimelineSyncStatus } from "../states";

const STATES: Record<string, TimelineSyncState> = {
  none: null,
  loading: { status: "loading" },
  reconnecting: { status: "reconnecting" },
  "quiet-reconnecting": { status: "reconnecting", quiet: true },
  updating: { status: "catching_up", ui: "status" },
  "quiet-updating": { status: "catching_up", ui: "status", quiet: true },
};
const sync = signal<TimelineSyncState>(null);

mount(() => (
  <Window id="main" title="Sync status dev" defaultSize={{ width: 900, height: 400 }}>
    <AppearanceProvider>
      <View class="flex-1 bg-surface0">
        <View class="h-9 flex-row items-center gap-2 px-4">
          {Object.entries(STATES).map(([id, state]) => (
            <View testID={`set-${id}`} class="rounded-md bg-surface2 px-2 py-1" onPress={() => sync.set(state)}>
              <Text class="text-foreground">{id}</Text>
            </View>
          ))}
        </View>
        <View class="relative flex-1">
          <TimelineSyncStatus sync={sync()} />
        </View>
      </View>
    </AppearanceProvider>
  </Window>
));
