// The fixed Work tab's body: the Work card (whose own ScrollArea scrolls it) with the sheet
// variant while the shell shows the side panel as a sheet; a jump closes the sheet first. On a phone it lists the
// session's tasks too (`workSheetListsTasks`).
import { type JSX } from "nsh";
import { hideSidePanel, sidePanelSheetVisible, type SidePanelScope } from "../../app";
import { useCore } from "../../core";
import { createSessionTasks } from "../composer";
import { WorkCard, workSheetListsTasks } from "../work";

export function WorkTabBody(props: { scope: SidePanelScope }): JSX.Element {
  const scope = props.scope;
  const sessionId = scope.sessionId ?? "";
  const core = useCore();
  const host = () => core.host(scope.hostId);
  const tasks = createSessionTasks({
    host,
    sessionId: () => sessionId,
    timeline: () => host()?.timeline(sessionId),
    enabled: workSheetListsTasks,
  });
  return (
    <If
      when={sidePanelSheetVisible()}
      else={<WorkCard hostId={scope.hostId} sessionId={sessionId} variant="tab" tasks={tasks} />}
    >
      <WorkCard hostId={scope.hostId} sessionId={sessionId} variant="sheet" tasks={tasks} onNavigate={() => hideSidePanel(scope, "sheet")} />
    </If>
  );
}
