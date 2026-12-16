// Gallery page for the composer round: the discs, a borderless search row, and Selects with a placement, a
// popup width and a custom trigger.
import { signal, View } from "nsh";
import { DiscButton } from "../controls/disc-button";
import { SearchInput } from "../controls/inline-input";
import { Select, type SelectOption } from "../controls/select";
import { Icon } from "../icons/Icon";
import { UiText } from "../text";
import { Caption, Row, Section } from "./parts";

const THINKING: readonly SelectOption[] = [
  { value: "low", label: "Low", leading: <Icon name="brain" size={16} color="foreground" /> },
  { value: "medium", label: "Medium", leading: <Icon name="brain" size={16} color="foreground" /> },
  { value: "high", label: "High", leading: <Icon name="brain" size={16} color="foreground" /> },
];

function ToolbarPill(props: { label: string }) {
  return (
    <View class="h-7 flex-row items-center gap-1 rounded-(--radius-control) px-2 hover:bg-surface2 active:bg-surface0">
      <Icon name="brain" size={16} color="foreground-muted" />
      <UiText color="foreground-muted">{props.label}</UiText>
      <Icon name="chevron-down" size={14} color="foreground-muted" />
    </View>
  );
}

export function ComposerKitPage() {
  const query = signal("");
  const thinking = signal<string>("medium");
  return (
    <View class="gap-6">
      <Section title="DiscButton">
        <Row>
          <DiscButton accessibilityLabel="Create" icon="corner-down-left" testID="disc-create" />
          <DiscButton accessibilityLabel="Sending" loading testID="disc-loading" />
          <DiscButton accessibilityLabel="Send" disabled testID="disc-disabled" />
          <DiscButton tone="stop" accessibilityLabel="Canceling" loading testID="disc-stop-loading" />
        </Row>
      </Section>
      <Section title="SearchInput: inline (popover header), sheet and plain">
        <View class="w-[360px] overflow-hidden rounded-(--radius-legacy-8) border border-border bg-surface0">
          <SearchInput variant="inline" value={query()} onChange={(e) => query.set(e.value)} placeholder="Search models..." testID="search-inline" rowTestID="search-inline-row" />
          <View class="px-3 py-2">
            <Caption testID="search-value">{`query: ${query()}`}</Caption>
          </View>
        </View>
        <View class="w-[360px] rounded-(--radius-legacy-8) border border-border bg-surface1 pt-3">
          <SearchInput variant="sheet" placeholder="Search shortcuts" testID="search-sheet" />
        </View>
      </Section>
      <Section title="Select: placement top, align start, popup min width 200, custom trigger, option test ids">
        <Row>
          <Select
            options={THINKING}
            value={thinking()}
            onChange={thinking.set}
            accessibilityLabel="Thinking"
            placement="top"
            align="start"
            popupMinWidth={200}
            trigger={<ToolbarPill label={THINKING.find((o) => o.value === thinking())?.label ?? ""} />}
            optionTestID={(value) => `thinking-${value}`}
            testID="select-thinking"
          />
          <Caption testID="thinking-value">{`thinking: ${thinking()}`}</Caption>
        </Row>
      </Section>
    </View>
  );
}