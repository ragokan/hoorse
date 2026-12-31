// The fixture app plus probes for the session header's shell parts: the side panel toggle (header and
// column), WorkspaceUnreachable, path links, the header's editor slot, a host retry on route focus,
// a screen suppressing the side panel, and the focus mode header.
// For src/app/workspace.test.tsx.
import { effect, mount, signal, Text, View } from "nsh";
import { createFixtureCore } from "../../core/fixtures";
import { useCore } from "../../core";
import { Button } from "../../ui";
import { revealInFilesCommand } from "../feature-commands";
import { hostConnection, hostLabel, manageHost, retryHost, WorkspaceUnreachable } from "../screens/workspace-unreachable";
import { WorkspaceHeaderEditorSlot } from "../layout/slots";
import { openPathLink } from "../navigation/path-links";
import { FocusModeHeader } from "../headers";
import { navigate, route } from "../navigation/router";
import { activeSidePanelScope, sidePanelColumnVisible, sidePanelSheetVisible, useSidePanelSuppressed } from "../panels/active";
import { activeSidePanelFile, sidePanel } from "../panels/side-panel-store";
import { SidePanelToggle } from "../panels/SidePanelToggle";
import { HoorseApp } from "../root";

const reveals = signal<string[]>([]);
const opened = signal("");
const showUnreachable = signal(false);
const suppress = signal(false);
// Leaves the route as the side panel sheet comes up: the sheet covers these probes, so a test can't press one then.
const leaveOnSheet = signal(false);
effect(() => {
  if (!leaveOnSheet() || !sidePanelSheetVisible()) return;
  leaveOnSheet.set(false);
  navigate({ kind: "history" });
});

/** A screen's state view: hides the side panel while `suppress` holds. */
function Suppressor() {
  useSidePanelSuppressed(() => suppress());
  return <></>;
}
revealInFilesCommand.handle((request) => {
  reveals.set([...reveals(), `${request.path} expand:${request.expand}`]);
});
WorkspaceHeaderEditorSlot.register((props) => <Text>{`editor:${props.scope.folder}:${props.session?.sessionId ?? "-"}`}</Text>);

function Probes() {
  const core = useCore();
  const scope = () => activeSidePanelScope();
  const fileText = () => {
    const s = scope();
    const file = s ? activeSidePanelFile(s) : null;
    return file ? `${file.path}:${file.lineStart ?? ""}-${file.lineEnd ?? ""}` : "-";
  };
  const open = (path: string, lines?: { lineStart: number; lineEnd?: number }) => {
    const s = scope();
    void openPathLink({ hostId: "local", folder: s?.folder ?? null, sessionId: s?.sessionId ?? null, path, ...lines }).then((d) => opened.set(d ? `${d.kind}:${d.path}` : "none"));
  };
  return (
    <View class="absolute bottom-2 left-2 gap-1 bg-surface1 p-2">
      <Text testID="workspace-state">
        {`route:${route().kind}${route().kind === "folder" ? `:${(route() as { folder: string }).folder}` : ""}${route().kind === "settings" ? `:${(route() as { page: string }).page}` : ""} open:${scope() ? sidePanel(scope()!).open : "-"} active:${scope() ? sidePanel(scope()!).activeTabId : "-"} file:${fileText()} opened:${opened()} reveals:${reveals().join("|")} unreachable:${hostConnection("local")?.status === "error"} column:${sidePanelColumnVisible()} sheet:${sidePanelSheetVisible()}`}
      </Text>
      <Suppressor />
      <FocusModeHeader>
        <Text testID="normal-header">Header</Text>
      </FocusModeHeader>
      <View class="flex-row gap-1">
        <Button testID="toggle-suppress" onPress={() => suppress.set(!suppress())}>Suppress</Button>
        <Button testID="go-folder" onPress={() => navigate({ kind: "folder", hostId: "local", folder: scope()?.folder ?? "/" })}>
          Folder route
        </Button>
        <Button testID="go-session" onPress={() => navigate({ kind: "session", hostId: "local", sessionId: "ses_fx_idle" })}>
          Session route
        </Button>
        <Button testID="go-history" onPress={() => navigate({ kind: "history" })}>History route</Button>
        <Button testID="leave-on-sheet" onPress={() => leaveOnSheet.set(true)}>Leave on sheet</Button>
      </View>
      <If when={scope()}>
        {(s) => (
          <View class="flex-row items-center gap-2">
            <SidePanelToggle scope={s()} />
            <WorkspaceHeaderEditorSlot.Outlet scope={s()} session={{ hostId: "local", sessionId: "ses_fx_idle" }} />
          </View>
        )}
      </If>
      <Button testID="link-file" onPress={() => open("src/a.ts", { lineStart: 3, lineEnd: 9 })}>File</Button>
      <Button testID="link-dir" onPress={() => open(`${scope()?.folder}/src/`)}>Folder</Button>
      <Button testID="link-outside" onPress={() => open("../elsewhere/")}>Outside</Button>
      <Button
        testID="go-offline"
        onPress={() => {
          // The fixture link's own status setter: a failed connection ("error", "Fixture error").
          (core.host("local")?.link as unknown as { setStatus(status: string): void }).setStatus("error");
          showUnreachable.set(true);
        }}
      >
        Fail host
      </Button>
      <If when={showUnreachable()}>
        <View class="h-64 w-96">
          <WorkspaceUnreachable
            hostName={hostLabel("local")}
            connectionStatus={hostConnection("local")?.status ?? "offline"}
            lastError={hostConnection("local")?.lastError}
            onRetry={() => retryHost("local")}
            onManageHost={() => manageHost("local")}
          />
        </View>
      </If>
    </View>
  );
}

mount(() => (
  <HoorseApp core={createFixtureCore()}>
    <Probes />
  </HoorseApp>
));