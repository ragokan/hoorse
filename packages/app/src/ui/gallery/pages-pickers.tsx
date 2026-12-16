// Gallery page for the pickers round: the anchored searchable combobox (with branches as its demo data), and
// popup triggers whose tooltips stay hidden while their popup is open (one Escape closes the popup).
import { signal, View, type ViewRef } from "nsh";
import { Button } from "../controls/button";
import { type ComboboxOption, ComboboxPopover } from "../controls/combobox-popover";
import { IconButton } from "../controls/icon-button";
import { Menu, MenuItem } from "../controls/menu";
import { Popover } from "../controls/popover";
import { Pressable } from "../controls/pressable";
import { Select } from "../controls/select";
import { TOOLTIP_DELAY, TooltipContent } from "../controls/tooltip";
import { Icon } from "../icons/Icon";
import { UiText } from "../text";
import { Caption, Row, Section } from "./parts";

const BRANCH_NAMES = [
  "main",
  "feature/retry-jitter",
  "fix/main-crash",
  "release/1.2",
  ...Array.from({ length: 26 }, (_, i) => `topic/branch-${String(i + 1).padStart(2, "0")}`),
];

function branchOptions(): ComboboxOption[] {
  return BRANCH_NAMES.map((name) => ({ value: name, label: name, leading: <Icon name="git-branch" size={14} color="foreground-muted" /> }));
}

/** A toolbar label trigger: the branch name and a chevron, `surface2` while open. */
function BranchTrigger(props: { label: string; open: boolean }) {
  return (
    <Pressable
      class="h-7 flex-row items-center gap-1 rounded-(--radius-small) px-2 hover:bg-surface2 aria-expanded:bg-surface2"
      accessibilityLabel={`Current branch: ${props.label}. Press to switch branch.`}
      tooltip={<TooltipContent label="Switch folder branch" placement="bottom" delay={TOOLTIP_DELAY.toolbar} />}
      testID="branch-trigger"
    >
      <UiText size="sm" numberOfLines={1}>
        {props.label}
      </UiText>
      <Icon name="chevron-down" size={14} color="foreground-muted" />
    </Pressable>
  );
}

function BranchSwitcherDemo() {
  const branch = signal("feature/retry-jitter");
  const open = signal(false);
  const failed = signal(false);
  const picks = signal(0);
  return (
    <Row>
      <ComboboxPopover
        trigger={<BranchTrigger label={branch()} open={open()} />}
        options={failed() ? [] : branchOptions()}
        value={branch()}
        onSelect={(value) => {
          picks.set(picks() + 1);
          branch.set(value);
        }}
        open={open()}
        onOpenChange={open.set}
        searchPlaceholder="Filter branches..."
        searchTestID="branch-search"
        emptyText={failed() ? "" : "No branches found."}
        footer={
          failed() ? (
            <View class="gap-2 p-3" role="alert">
              <UiText size="sm" color="destructive-text">
                Could not load branches. Reopen the picker to try again.
              </UiText>
            </View>
          ) : undefined
        }
        minWidth={280}
        optionTestID={(value) => `branch-option-${value}`}
        testID="branch-picker"
      />
      <Button variant="outline" size="sm" onPress={() => failed.set(!failed())} testID="branch-toggle-error">
        {failed() ? "Load branches" : "Fail loading"}
      </Button>
      <Caption testID="branch-state">{`branch: ${branch()} · picks: ${picks()} · open: ${open() ? "yes" : "no"}`}</Caption>
    </Row>
  );
}

/**
 * A host picker shape: made on opening against a button (`anchor`, a view),
 * above it and start-aligned, each row with a settings button floated beside it (`trailingAction`).
 */
function AnchoredComboboxDemo() {
  const open = signal(false);
  const picked = signal("none");
  let button: ViewRef | undefined;
  const settings = (value: string, label: string) => (
    <Pressable
      role="button"
      accessibilityLabel={`Open ${label} settings`}
      class="flex-1 justify-center pl-2 pr-3"
      onPress={() => {
        picked.set(`settings:${value}`);
        open.set(false);
      }}
      testID={`anchored-combobox-settings-${value}`}
    >
      <Icon name="settings" size="sm" color="foreground-muted" />
    </Pressable>
  );
  return (
    <Row>
      <View ref={(node: ViewRef) => (button = node)}>
        <Button variant="outline" size="sm" testID="anchored-combobox-button" onPress={() => open.set(!open())}>
          Hosts
        </Button>
      </View>
      <If when={open()}>
        <ComboboxPopover
          anchor={button!}
          open
          onOpenChange={(next) => {
            if (!next) open.set(false);
          }}
          options={[
            { value: "mac", label: "studio", description: "127.0.0.1:3737", trailingAction: settings("mac", "studio") },
            { value: "buildbox", label: "Build box", description: "10.0.0.4", trailingAction: settings("buildbox", "Build box") },
          ]}
          value=""
          onSelect={(value) => {
            picked.set(value);
            open.set(false);
          }}
          searchable={false}
          placement="top"
          align="start"
          minWidth={240}
          optionTestID={(value) => `anchored-combobox-option-${value}`}
          testID="anchored-combobox"
        />
      </If>
      <Caption testID="anchored-combobox-state">{`picked: ${picked()}`}</Caption>
    </Row>
  );
}

export function PickerKitPage() {
  const last = signal("none");
  const model = signal("sonnet");
  return (
    <View class="gap-6">
      <Section title="ComboboxPopover with a trigger (search, arrows and Return, empty line, a footer)">
        <BranchSwitcherDemo />
      </Section>
      <Section title="ComboboxPopover against an anchor, rows with a floating trailing action (the host picker)">
        <AnchoredComboboxDemo />
      </Section>
      <Section title="Trigger tooltips stay hidden while the popup is open, so one Escape closes it">
        <Row>
          <Menu trigger={<IconButton icon="dots" accessibilityLabel="More" tooltip="More actions" testID="tip-menu-trigger" />}>
            <MenuItem label="Rename" onSelect={() => last.set("rename")} testID="tip-menu-rename" />
            <MenuItem label="Archive" onSelect={() => last.set("archive")} testID="tip-menu-archive" />
          </Menu>
          <Popover trigger={<IconButton icon="info" accessibilityLabel="Details" tooltip="Show details" testID="tip-popover-trigger" />} class="w-[220px] p-3">
            <UiText testID="tip-popover-content">Branch details</UiText>
          </Popover>
          <Select
            options={[
              { value: "sonnet", label: "Sonnet" },
              { value: "opus", label: "Opus" },
            ]}
            value={model()}
            onChange={model.set}
            accessibilityLabel="Model"
            trigger={
              <View class="h-7 flex-row items-center gap-1 rounded-(--radius-small) px-2" tooltip={<TooltipContent label="Choose model" />} testID="tip-select-trigger">
                <UiText size="sm">{model()}</UiText>
                <Icon name="chevron-down" size={14} color="foreground-muted" />
              </View>
            }
            optionTestID={(value) => `tip-select-${value}`}
          />
          <Caption testID="tip-last">{`last: ${last()}`}</Caption>
        </Row>
      </Section>
    </View>
  );
}