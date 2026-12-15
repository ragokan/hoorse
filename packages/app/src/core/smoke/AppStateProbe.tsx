// A throwaway entry for app-state-smoke.test.tsx: `watchAppState` in a component, over NSH's real
// `lifecycle()`, `network()` and `wakeCount()`, printing what each change asks of the hosts, and
// whether background reads are off (hosts/reduced-data.ts).
import { Text, View, mount, signal } from "nsh";
import { appStateActions, watchAppState, type AppState, type AppStateAction } from "../hosts/app-state";
import { reducedData } from "../hosts/reduced-data";

const log = signal<string[]>([]);
let previous: AppState | null = null;

function describe(action: AppStateAction): string {
  if (action.kind === "visible") return `visible:${action.visible}`;
  if (action.kind === "opened") return "opened";
  return `${action.kind}:${action.reason}`;
}

const core = {
  setAppState(state: AppState) {
    const actions = appStateActions(previous, state);
    previous = state;
    if (actions.length) log.update((lines) => [...lines, ...actions.map(describe)]);
  },
};

function AppStateProbe() {
  watchAppState(core);
  return (
    <View class="flex-1">
      <Text testID="log">{() => `LOG ${log().join(" ")}`}</Text>
      <Text testID="data">{() => (reducedData() ? "DATA saver" : "DATA normal")}</Text>
    </View>
  );
}

mount(AppStateProbe);
