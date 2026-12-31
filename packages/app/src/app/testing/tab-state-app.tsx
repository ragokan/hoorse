// The fixture app with side panel tabs that count their mounts and write the panel's record on each press: the fixed
// Files tab and closable probe tabs (probe, B, C). "Select Files" selects it without opening the panel. For
// src/app/tab-state.test.tsx.
import { mount, signal, Text, untracked, View } from "nsh";
import { createFixtureCore } from "../../core/fixtures";
import { Button } from "../../ui";
import { activeSidePanelScope } from "../panels/active";
import { closeSidePanelTabs, FILES_TAB_ID, openInSidePanel, selectSidePanelTab, setSidePanelOpen, sidePanel } from "../panels/side-panel-store";
import { type PanelTabProps, registerPanelTabKind } from "../panels/tab-kinds";
import { HoorseApp } from "../root";

const mounts = signal<Record<string, number>>({});
const writes = signal<Record<string, number>>({});

/** A tab body: counts its mounts; each press of its button writes the panel's record once (its target again). */
function StateTab(props: PanelTabProps & { name: string }) {
  const name = props.name;
  const counts = untracked(mounts);
  mounts.set({ ...counts, [name]: (counts[name] ?? 0) + 1 });
  return (
    <View class="flex-1 items-center justify-center gap-2" testID={`${name}-surface`}>
      <Text testID={`${name}-value`}>{`${name} writes:${writes()[name] ?? 0}`}</Text>
      <Button
        testID={`${name}-write`}
        onPress={() => {
          const count = (untracked(writes)[name] ?? 0) + 1;
          writes.set({ ...untracked(writes), [name]: count });
          openInSidePanel({ scope: props.scope, target: { kind: props.target().kind, count } });
        }}
      >
        Write
      </Button>
    </View>
  );
}

registerPanelTabKind({ kind: "files", title: () => "Files", render: (props) => <StateTab {...props} name="files" /> });
registerPanelTabKind({ kind: "probe-state", title: () => "State", resourceKey: () => "probe-state", render: (props) => <StateTab {...props} name="probe" /> });
// Two more closable kinds, so a panel can hold more tabs than it keeps mounted (the last three).
registerPanelTabKind({ kind: "probe-b", title: () => "B", resourceKey: () => "probe-b", render: (props) => <StateTab {...props} name="b" /> });
registerPanelTabKind({ kind: "probe-c", title: () => "C", resourceKey: () => "probe-c", render: (props) => <StateTab {...props} name="c" /> });

function Probes() {
  const scope = () => activeSidePanelScope();
  return (
    <View class="absolute bottom-2 left-2 gap-1 bg-surface1 p-2" testID="tab-state-probes">
      <Text>{`mounts files:${mounts().files ?? 0} probe:${mounts().probe ?? 0}`}</Text>
      <Text>{`more b:${mounts().b ?? 0} c:${mounts().c ?? 0}`}</Text>
      <View class="flex-row gap-1">
        <Button testID="show-files" onPress={() => { const s = scope(); if (s) { setSidePanelOpen(s, true); selectSidePanelTab(s, FILES_TAB_ID); } }}>
          Files
        </Button>
        <Button testID="select-files" onPress={() => { const s = scope(); if (s) selectSidePanelTab(s, FILES_TAB_ID); }}>
          Select Files
        </Button>
        <Button testID="open-probe" onPress={() => { const s = scope(); if (s) openInSidePanel({ scope: s, target: { kind: "probe-state" } }); }}>
          Probe tab
        </Button>
        <Button testID="open-probe-b" onPress={() => { const s = scope(); if (s) openInSidePanel({ scope: s, target: { kind: "probe-b" } }); }}>
          Tab B
        </Button>
        <Button
          testID="close-probe-b"
          onPress={() => {
            const s = scope();
            if (s) closeSidePanelTabs(s, sidePanel(s).tabs.filter((t) => t.target.kind === "probe-b").map((t) => t.id));
          }}
        >
          Close B
        </Button>
        <Button testID="open-probe-c" onPress={() => { const s = scope(); if (s) openInSidePanel({ scope: s, target: { kind: "probe-c" } }); }}>
          Tab C
        </Button>
      </View>
    </View>
  );
}

mount(() => (
  <HoorseApp core={createFixtureCore()}>
    <Probes />
  </HoorseApp>
));