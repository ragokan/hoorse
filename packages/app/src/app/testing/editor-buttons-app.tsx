// The fixture app with the header's editor slot (its default, the Open in Zed button) on the
// session header, the folder header, a remote host's header (buildbox, reached over SSH as
// buildbox.local) and an unknown host's (no SSH address), over a stubbed launch runtime: launches are
// recorded, nothing runs. For src/app/editor-buttons.test.tsx (headless and --target web).
import { mount, signal, Text, untracked, View } from "nsh";
import { createFixtureCore } from "../../core/fixtures";
import { Button } from "../../ui";
import { configureDesktopEditors } from "../desktop/editors";
import { WorkspaceHeaderEditorSlot } from "../layout/slots";
import { openInSidePanel, setSidePanelFocus } from "../panels/side-panel-store";
import { HoorseApp } from "../root";

const FOLDER = "/Users/demo/code/aurora";
const launched = signal<string[]>([]);
/** The commands that are missing (ENOENT), for the fall-through and "isn't installed". */
const missing = signal<readonly string[]>([]);
/** Zed's bundle tool in /Applications and in ~/Applications (the fixture's home), the two places the launcher tries after the command. */
const ZED_TOOLS = ["/Applications/Zed.app/Contents/MacOS/cli", "/Users/demo/Applications/Zed.app/Contents/MacOS/cli"];
const record = (entry: string) => launched.set([...untracked(launched), entry]);
const enoent = (command: string) => Object.assign(new Error(`spawn ${command} ENOENT`), { code: "ENOENT" });

configureDesktopEditors({
  available: true,
  home: () => "/Users/demo",
  pathExists: async (path) => path.startsWith(FOLDER),
  revealPath: async (path) => record(`reveal ${path}`),
  spawnDetached: ({ command, args }) => {
    if (untracked(missing).includes(command)) throw enoent(command);
    record([command, ...args].join(" "));
  },
  // LaunchServices (`open -b <bundle id>`): exits 1 for an app it doesn't know (a bundle id in `missing`).
  runToExit: async ({ command, args }) => {
    if (untracked(missing).includes(command)) throw enoent(command);
    if (untracked(missing).includes(args[args.indexOf("-b") + 1] ?? "")) return 1;
    record([command, ...args].join(" "));
    return 0;
  },
});

function Probes() {
  const scope = { hostId: "local", folder: FOLDER, sessionId: "ses_fx_idle" };
  return (
    <View class="absolute bottom-2 left-2 gap-2 bg-surface1 p-2" testID="editor-probes">
      <Text>{`launched:${launched().join("|")}`}</Text>
      <View class="flex-row items-center gap-3">
        <View class="h-9 flex-row items-center gap-1" testID="session-header">
          <Text>Session</Text>
          <WorkspaceHeaderEditorSlot.Outlet scope={scope} session={{ hostId: "local", sessionId: "ses_fx_idle" }} />
        </View>
        <View class="h-9 flex-row items-center gap-1" testID="folder-header">
          <Text>Folder</Text>
          <WorkspaceHeaderEditorSlot.Outlet scope={scope} session={null} />
        </View>
        <View class="h-9 flex-row items-center gap-1" testID="remote-header">
          <Text>Remote</Text>
          <WorkspaceHeaderEditorSlot.Outlet scope={{ hostId: "buildbox", folder: "/srv/app", sessionId: null }} session={null} />
        </View>
        <View class="h-9 flex-row items-center gap-1" testID="unknown-header">
          <Text>Unknown</Text>
          <WorkspaceHeaderEditorSlot.Outlet scope={{ hostId: "nowhere", folder: "/srv/app", sessionId: null }} session={null} />
        </View>
      </View>
      <View class="flex-row gap-1">
        <Button testID="open-file" onPress={() => openInSidePanel({ scope, target: { kind: "file", path: "src/events.ts", lineStart: 12 } })}>
          Open file tab
        </Button>
        <Button testID="focus-panel" onPress={() => setSidePanelFocus(scope, "panel")}>Panel focus</Button>
        <Button testID="focus-chat" onPress={() => setSidePanelFocus(scope, "chat")}>Chat focus</Button>
        <Button testID="zed-cli-missing" onPress={() => missing.set(["zed"])}>No zed command</Button>
        <Button testID="zed-commands-missing" onPress={() => missing.set(["zed", ...ZED_TOOLS])}>
          No Zed command or tool
        </Button>
        <Button testID="zed-missing" onPress={() => missing.set(["zed", ...ZED_TOOLS, "dev.zed.Zed"])}>
          No Zed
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