// What the overlay controls draw, at fixed places (used by segmented.test.tsx):
// the segmented control in each size and state, the card dialog and the top-anchored panel dialog.
import { mount, signal, View } from "nsh";
import { Dialog } from "../dialog";
import { PanelDialog, PanelDialogPanel } from "../panel-dialog";
import { SegmentedControl, type SegmentedOption } from "../segmented";
import { Button } from "../button";
import { UiText } from "../../text";

const MODES: SegmentedOption<string>[] = [
  { value: "build", label: "Build", icon: "wrench", testID: "md-build" },
  { value: "plan", label: "Plan", icon: "list-tree", testID: "md-plan" },
  { value: "ask", label: "Ask", testID: "md-ask" },
];
const LABELS = (id: string): SegmentedOption<string>[] => [
  { value: "list", label: "List", testID: `${id}-list` },
  { value: "grid", label: "Grid", testID: `${id}-grid` },
  { value: "table", label: "Table", testID: `${id}-table` },
];

function Demo() {
  const md = signal("build");
  const sm = signal("list");
  const xs = signal("grid");
  const icons = signal("list");
  const off = signal("build");
  const wrapped = signal("list");
  const dialog = signal(false);
  const panel = signal(false);
  return (
    <View class="flex-1 gap-4 bg-surface0 p-6">
      <View class="flex-row items-center gap-4">
        <Button variant="secondary" size="sm" onPress={() => dialog.set(true)} testID="open-dialog">Open dialog</Button>
        <Button variant="secondary" size="sm" onPress={() => panel.set(true)} testID="open-panel">Open panel</Button>
        <UiText size="sm" testID="value">{`${md()} ${sm()} ${xs()} ${icons()} ${off()} ${wrapped()}`}</UiText>
      </View>
      <SegmentedControl options={MODES} value={md()} onChange={md.set} testID="seg-md" />
      <SegmentedControl size="sm" options={LABELS("sm")} value={sm()} onChange={sm.set} testID="seg-sm" />
      <SegmentedControl size="xs" options={LABELS("xs")} value={xs()} onChange={xs.set} testID="seg-xs" />
      <SegmentedControl
        size="sm"
        options={[
          { value: "list", label: "List", icon: "list-tree", testID: "icons-list" },
          { value: "grid", label: "Grid", icon: "sidebar", testID: "icons-grid" },
        ]}
        value={icons()}
        onChange={icons.set}
        testID="seg-icons"
      />
      <SegmentedControl
        options={[
          { value: "build", label: "Build", testID: "off-build" },
          { value: "plan", label: "Plan", disabled: true, testID: "off-plan" },
          { value: "ask", label: "Ask", testID: "off-ask" },
        ]}
        value={off()}
        onChange={off.set}
        testID="seg-off"
      />
      <View style={{ width: 180 }}>
        <SegmentedControl size="sm" wrap options={LABELS("wrap")} value={wrapped()} onChange={wrapped.set} testID="seg-wrap" />
      </View>
      <Dialog
        open={dialog()}
        onClose={() => dialog.set(false)}
        title="Connect host"
        subtitle="Pick how to reach it"
        testID="dialog"
        footerAlign="end"
        footer={
          <>
            <Button variant="secondary" size="sm" onPress={() => dialog.set(false)} testID="dialog-cancel">Cancel</Button>
            <Button size="sm" onPress={() => dialog.set(false)}>Connect</Button>
          </>
        }
      >
        <UiText size="sm" color="foreground-muted">A card in the dialog surface.</UiText>
      </Dialog>
      <PanelDialog open={panel()} accessibilityLabel="Choose host" onClose={() => panel.set(false)} testID="panel" backdropTestID="panel-backdrop">
        <PanelDialogPanel testID="panel-body" accessibilityLabel="Choose host">
          <View class="gap-2 p-4">
            <UiText size="base" weight="medium">Choose host</UiText>
            <UiText size="sm" color="foreground-muted">The top-anchored panel, 48 pt below the top.</UiText>
          </View>
        </PanelDialogPanel>
      </PanelDialog>
    </View>
  );
}

mount(() => <Demo />);
