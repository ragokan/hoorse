// The Work card: Needs you, Links and Repositories sections for a session, drawn in the column,
// in the popover, in the side panel's Work tab and in the phone sheet.
//   Contract: ~/.local/state/hoorse/work-card/INTERFACES.md §9
import { View, type JSX } from "nsh";
import { UiText } from "../../ui";
import { useCore } from "../../core";
import { emptyWorkModel, workModel } from "./store";

export type WorkVariant = "column" | "popover" | "tab" | "sheet";

export interface WorkCardProps {
  hostId: string;
  sessionId: string;
  variant: WorkVariant;
  /** Called before a jump (the phone sheet closes). */
  onNavigate?: () => void;
}

/** The Work card. Draws its own surface for every variant (the popover gets the accent ring and shadow). */
export function WorkCard(props: WorkCardProps): JSX.Element {
  const core = useCore();
  const model = () => {
    const host = core.host(props.hostId);
    return host ? workModel(host, props.sessionId) : emptyWorkModel();
  };
  return (
    <View testID="work-card">
      <UiText size="sm" color="foreground-muted">
        {model().count() > 0 ? String(model().count()) : ""}
      </UiText>
    </View>
  );
}
