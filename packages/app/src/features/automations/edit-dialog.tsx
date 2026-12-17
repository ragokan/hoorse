// The automation edit form (`edit-dialog.tsx`): a FormDialog (a bottom sheet in the compact layout, the card elsewhere) over
// `AutomationEditModel`. Name, trigger (Once / Every / Cron and its value), the action's text, Expires and, for code and
// shell actions, Timeout; Save sends only what changed (`PATCH …/{id}`). The footer holds Cancel, Save and a failed
// save's message, so the keyboard never hides them.
import { View } from "nsh";
import { hostAutomations } from "../../core/ext";
import { isCompact } from "../../app/platform/form-factor";
import { FormDialog, FormField, SegmentedControl, TextField } from "../../ui";
import { actionText, TRIGGER_KINDS, type AutomationEditModel, type TriggerKind } from "./edit-model";
import { refreshPoolResume, type AutomationHost } from "./model";

// Every field shows the model's draft (`value`), as RenameDialog does: an uncontrolled `defaultValue` showed nothing in the
// headless web run, and the draft has one owner either way.
const TRIGGER_HINTS = (tz: string): Record<TriggerKind, string> => ({
  at: `A time in ${tz} like 2026-12-25T09:00, or "in 20 minutes".`,
  every: 'An interval like "1 hour".',
  cron: `Five fields like 0 9 * * 1-5, in ${tz}.`,
});

const TRIGGER_PLACEHOLDERS: Record<TriggerKind, string> = { at: "in 20 minutes", every: "1 hour", cron: "0 9 * * 1-5" };

export function AutomationEditDialog(props: {
  model: AutomationEditModel;
  host: AutomationHost;
  open: boolean;
  onClose: () => void;
  /** The sheet has gone (its exit finished). */
  onDismiss?: () => void;
  /** The edit is saved. */
  onSaved: () => void;
}) {
  const model = () => props.model;
  const size = () => (isCompact() ? "md" : "sm");
  const action = () => actionText(model().info.action);
  const tz = () => model().info.tz;
  const save = async () => {
    const { id, sessionID } = model().info;
    const done = await model().submit((patch) => hostAutomations(props.host.store).update(id, patch));
    refreshPoolResume(props.host.store, sessionID);
    if (!done) return;
    props.onSaved();
    props.onClose();
  };
  return (
    <FormDialog
      open={props.open}
      title="Edit automation"
      onClose={props.onClose}
      onDismiss={() => props.onDismiss?.()}
      pending={model().pending()}
      error={model().failure()}
      errorTestID="automation-edit-error"
      cancel={{ testID: "automation-edit-cancel" }}
      submit={{
        label: "Save",
        pendingLabel: "Saving...",
        onPress: () => void save(),
        disabled: !model().changed(),
        testID: "automation-edit-save",
      }}
      testID="automation-edit"
    >
      <FormField label="Name" error={model().error("name")} testID="automation-edit-name-field">
        <TextField
          size={size()}
          value={model().name()}
          placeholder="Name"
          readonly={model().pending()}
          autoFocus
          testID="automation-edit-name"
          onChange={(value) => model().setName(value)}
        />
      </FormField>
      <FormField label="Trigger" hint={TRIGGER_HINTS(tz())[model().kind()]} error={model().error("trigger")} testID="automation-edit-trigger-field">
        <View class="items-start">
          <SegmentedControl
            size="sm"
            value={model().kind()}
            onChange={(kind) => model().setKind(kind)}
            options={TRIGGER_KINDS}
            testID="automation-edit-kind"
          />
        </View>
        <TextField
          size={size()}
          value={model().triggerText()}
          placeholder={TRIGGER_PLACEHOLDERS[model().kind()]}
          mono={model().kind() === "cron"}
          readonly={model().pending()}
          testID="automation-edit-trigger"
          onChange={(value) => model().setTrigger(value)}
        />
      </FormField>
      <FormField label={action().label} error={model().error("action")} testID="automation-edit-action-field">
        <TextField
          size={size()}
          multiline
          mono={action().mono}
          value={model().action()}
          readonly={model().pending()}
          testID="automation-edit-action"
          onChange={(value) => model().setAction(value)}
        />
      </FormField>
      <FormField label="Expires" hint={`Empty for never. An instant, a time in ${tz()} or "in 8 hours".`} testID="automation-edit-expires-field">
        <TextField
          size={size()}
          value={model().expires()}
          placeholder="Never"
          readonly={model().pending()}
          testID="automation-edit-expires"
          onChange={(value) => model().setExpires(value)}
        />
      </FormField>
      <If when={model().hasTimeout}>
        <FormField label="Timeout" hint='Empty for no limit. A duration like "10 minutes".' testID="automation-edit-timeout-field">
          <TextField
            size={size()}
            value={model().timeout()}
            placeholder="No limit"
            readonly={model().pending()}
            testID="automation-edit-timeout"
            onChange={(value) => model().setTimeout(value)}
          />
        </FormField>
      </If>
    </FormDialog>
  );
}
