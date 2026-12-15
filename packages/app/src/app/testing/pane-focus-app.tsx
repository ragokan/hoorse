// The fixture app with probe panes for pane focus (panels/pane-focus.tsx): a chat screen and side
// panel tabs that each bind ⌘F while their pane is interactive. For src/app/pane-focus.test.tsx.
import { cleanup, effect, keymap, mount, signal, Text, untracked, View } from "nsh";
import { createFixtureCore } from "../../core/fixtures";
import { Button } from "../../ui";
import { registerScreen } from "../navigation/screens";
import { activeSidePanelScope } from "../panels/active";
import { usePaneFocus } from "../panels/pane-focus";
import { closeSidePanelTabs, openInSidePanel, sidePanel, sidePanelFocus } from "../panels/side-panel-store";
import { registerPanelTabKind } from "../panels/tab-kinds";
import { HoorseApp } from "../root";

const finds = signal<string[]>([]);

/** ⌘F for `who` while its pane is interactive, as a pane's Find binds it. */
function bindFind(who: string) {
  const pane = usePaneFocus();
  effect(() => {
    if (!pane.interactive()) return;
    cleanup(keymap.bind("mod+f", () => finds.set([...untracked(finds), who]), { when: "always", overFocused: true }));
  });
}

registerScreen("session", () => {
  bindFind("chat");
  return (
    <View class="flex-1 items-center justify-center gap-2" testID="chat-surface">
      <Text>Chat</Text>
      <Button testID="chat-button" onPress={() => {}}>
        Jump
      </Button>
    </View>
  );
});
registerPanelTabKind({
  kind: "probe-viewer",
  title: () => "Viewer",
  render: () => {
    bindFind("viewer");
    // Local state a remount would lose: the retention test presses the button, switches tabs
    // away and back, and reads the count (pane-focus.test.tsx).
    const presses = signal(0);
    return (
      <View class="flex-1 items-center justify-center gap-2" testID="viewer-surface">
        <Text>Viewer</Text>
        <Text>{"pressed:" + presses()}</Text>
        <Button testID="viewer-button" onPress={() => presses.set(presses() + 1)}>
          Copy path
        </Button>
      </View>
    );
  },
});
registerPanelTabKind({
  kind: "probe-side-chat",
  title: () => "Side chat",
  focusOnOpen: true,
  render: () => {
    bindFind("side-chat");
    return (
      <View class="flex-1 items-center justify-center" testID="side-chat-surface">
        <Text>Side chat</Text>
      </View>
    );
  },
});

function Probes() {
  const scope = () => activeSidePanelScope();
  const open = (kind: string) => {
    const s = scope();
    if (s) openInSidePanel({ scope: s, target: { kind } });
  };
  return (
    <View class="absolute bottom-2 left-2 gap-1 bg-surface1 p-2">
      <Text>
        {`focus:${scope() ? sidePanelFocus(scope()!) : "-"} open:${scope() ? sidePanel(scope()!).open : "-"} finds:${finds().join(",")}`}
      </Text>
      <View class="flex-row gap-1">
        <Button testID="open-viewer" onPress={() => open("probe-viewer")}>Viewer</Button>
        <Button testID="open-side-chat" onPress={() => open("probe-side-chat")}>Side chat</Button>
        <Button
          testID="close-active"
          onPress={() => {
            const s = scope();
            if (s) closeSidePanelTabs(s, [sidePanel(s).activeTabId]);
          }}
        >
          Close tab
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