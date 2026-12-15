// The session's open permission requests and questions, 8 apart (`permissionsContainer`), permissions first. The session frame hands
// them to the stream, which shows them at the transcript's end (agent-stream/view.tsx `renderLiveAuxiliaryNode`,
// `AgentStreamView`'s `pendingRequests`), on every platform. Each card keeps its own buttons and reason. Each card's
// draft slot (form-drafts.ts) is keyed by this host, so an answer in progress survives the chat screen unmounting.
import { View } from "nsh";
import type { HostStore, SessionTimeline } from "../../../core/index";
import { Alert } from "../../../ui/controls/alert";
import { PermissionRequestCard } from "./permission-card";
import { QuestionFormCard } from "./question-form-card";
import { formDraftSlot } from "./form-drafts";

export interface PendingInputsProps {
  host: HostStore;
  timeline: SessionTimeline;
  writable: boolean;
  /** The folder's questions too (`includeGlobalForms`: the route's chat, not a side panel's). */
  includeGlobalForms?: boolean;
  /** A compact layout (`useIsCompactFormFactor`): a side panel's chat says where folder questions are answered. */
  compact?: boolean;
}

/** Whether `PendingInputs` shows anything (the source's `renderSessionRequests` returning null when it doesn't). */
export function hasPendingInputs(props: PendingInputsProps): boolean {
  const globalForms = props.host.globalForms();
  return (
    props.timeline.permissions().length > 0 ||
    props.timeline.forms().length > 0 ||
    (!!(props.includeGlobalForms || props.compact) && globalForms.length > 0)
  );
}

export function PendingInputs(props: PendingInputsProps) {
  const permissions = () => props.timeline.permissions();
  const forms = () => (props.includeGlobalForms ? [...props.host.globalForms(), ...props.timeline.forms()] : props.timeline.forms());
  return (
    <If when={hasPendingInputs(props)}>
      <View class="gap-2" testID="pending-inputs">
        <If when={props.compact && !props.includeGlobalForms && props.host.globalForms().length > 0}>
          <Alert description="Close the side panel to answer folder input in the main conversation." testID="pending-inputs-global-forms" />
        </If>
        <Each of={permissions()} key={(request) => request.id}>
          {(request) => <PermissionRequestCard request={request()} host={props.host} messages={() => props.timeline.messages()} writable={props.writable} />}
        </Each>
        {/* Remount when the live defaults arrive. The saved draft still takes precedence. */}
        <Each
          of={forms()}
          key={(form) => JSON.stringify([form.id, form.fields.map((field) => "default" in field ? field.default : undefined)])}
        >
          {(form) => <QuestionFormCard form={form()} host={props.host} draft={formDraftSlot(props.host.id, form())} writable={props.writable} />}
        </Each>
      </View>
    </If>
  );
}
