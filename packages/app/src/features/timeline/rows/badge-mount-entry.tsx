// Dev entry for rows/expandable-badge-mount.test.tsx: one tool-call badge (with hover open-file button) mounted on demand, and
// an open one whose details and images count how often they are made while other rows open.
import { host, mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { AppearanceProvider } from "../../../ui/appearance";
import { ExpandableBadge } from "./expandable-badge";

const LONG_TARGET = "src/dispatch/a-very-long-module-path-that-cannot-fit-beside-the-label-and-diff-counts-in-one-row.ts";

const opened = signal<ReadonlySet<string>>(new Set());
host.on<string>("badge.open", (id) => opened.update((ids) => new Set([...ids, id])));

const made = { details: 0, images: 0 };
function Counted(props: { what: keyof typeof made }) {
  const count = ++made[props.what];
  return <Text testID={"badge-" + props.what}>{props.what + " " + count}</Text>;
}

function Page() {
  const shown = signal(false);
  const longShown = signal(false);
  return (
    <View class="flex-1 gap-4 bg-surface0 p-4">
      <Text testID="badge-mount-toggle" onPress={() => shown.update((value) => !value)}>Toggle badge</Text>
      <Text testID="badge-long-toggle" onPress={() => longShown.update((value) => !value)}>Toggle long badge</Text>
      <If when={opened().size > 0}>
        <ExpandableBadge
          label="Open"
          isExpanded={opened().has("first")}
          onToggle={() => {}}
          renderDetails={opened().has("first") ? () => <Counted what="details" /> : undefined}
          afterHeader={<Counted what="images" />}
          summary
        />
      </If>
      <If when={shown()}>
        <View testID="badge-mount-host" style={{ width: 600 }}>
          <ExpandableBadge
            testID="badge-mount-target"
            tool
            label="Edit"
            secondaryLabel="src/dispatch/backoff.ts"
            diffCounts={{ additions: 3, deletions: 1 }}
            icon="pencil"
            isExpanded={false}
            onToggle={() => {}}
            onOpenFile={() => {}}
          />
        </View>
      </If>
      <If when={longShown()}>
        <View testID="badge-long-host" style={{ width: 600 }}>
          <ExpandableBadge
            testID="badge-long-target"
            tool
            label="Edit"
            secondaryLabel={LONG_TARGET}
            diffCounts={{ additions: 12, deletions: 3 }}
            icon="pencil"
            isExpanded={false}
            onToggle={() => {}}
            onOpenFile={() => {}}
          />
        </View>
      </If>
    </View>
  );
}

mount(() => (
  <Window id="main" title="Badge mount dev" defaultSize={{ width: 800, height: 600 }} titleBar={{ style: "hidden", controlsOffset: { x: 16, y: 14 } }}>
    <AppearanceProvider>
      <Page />
    </AppearanceProvider>
  </Window>
));
