// The fixed Work tab's body: the Work card (whose own ScrollArea scrolls it) with the sheet
// variant while the shell shows the side panel as a sheet; a jump closes the sheet first.
import { type JSX } from "nsh";
import { hideSidePanel, sidePanelSheetVisible, type SidePanelScope } from "../../app";
import { WorkCard } from "../work";

export function WorkTabBody(props: { scope: SidePanelScope }): JSX.Element {
  const scope = props.scope;
  const sessionId = scope.sessionId ?? "";
  return (
    <If
      when={sidePanelSheetVisible()}
      else={<WorkCard hostId={scope.hostId} sessionId={sessionId} variant="tab" />}
    >
      <WorkCard hostId={scope.hostId} sessionId={sessionId} variant="sheet" onNavigate={() => hideSidePanel(scope, "sheet")} />
    </If>
  );
}
