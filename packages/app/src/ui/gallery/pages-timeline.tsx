// Gallery page for the timeline round: diff fills, a hover card that stays closed while its popover is open, and
// radio groups with arrow keys.
import { signal, Text, View, type ViewRef } from "nsh";
import { Button } from "../controls/button";
import { codeTextStyle, lineHeight, textSize, UiText } from "../text";
import { IconButton } from "../controls/icon-button";
import { HoverCard, Popover } from "../controls/popover";
import { RADIO_OPTION_CLASS, RadioGroup, RadioIndicator, RadioOption } from "../controls/radio";
import { Caption, Row, Section } from "./parts";

const CODE_TEXT = `font-mono ${textSize.code} ${lineHeight.code}`;

type DiffRow = { kind: "context" | "add" | "remove"; parts: readonly (readonly [string, boolean])[] };
const DIFF: readonly DiffRow[] = [
  { kind: "context", parts: [["export function formatPrice(cents: number) {", false]] },
  { kind: "remove", parts: [["  return \"$\" + ", false], ["amount", true], [";", false]] },
  { kind: "add", parts: [["  return \"$\" + ", false], ["amount.toFixed(2)", true], [";", false]] },
  { kind: "context", parts: [["}", false]] },
];
const DIFF_ROW: Record<DiffRow["kind"], string> = { context: "", add: "bg-diff-add-line", remove: "bg-diff-remove-line" };
const DIFF_WORD: Record<DiffRow["kind"], string> = { context: "", add: "bg-diff-add-highlight", remove: "bg-diff-remove-highlight" };
const DIFF_MARK: Record<DiffRow["kind"], string> = { context: " ", add: "+", remove: "-" };

function DiffSample() {
  return (
    <View class="w-[460px] overflow-hidden rounded-(--radius-legacy-8) border border-border bg-surface1" testID="diff-sample">
      {DIFF.map((row) => (
        <View class={`flex-row px-3 py-0.5 ${DIFF_ROW[row.kind]}`} testID={`diff-row-${row.kind}`}>
          <Text class={`${CODE_TEXT} w-4 text-foreground-muted`} style={codeTextStyle()}>{DIFF_MARK[row.kind]}</Text>
          <Text class={`${CODE_TEXT} text-foreground`} style={codeTextStyle()}>
            {row.parts.map(([text, changed]) => (changed ? <Text class={DIFF_WORD[row.kind]}>{text}</Text> : text))}
          </Text>
        </View>
      ))}
    </View>
  );
}

function StatsDemo() {
  const open = signal(false);
  return (
    <Row>
      <HoverCard
        disabled={open()}
        placement="top"
        testID="stats-hover"
        trigger={
          <Popover
            open={open()}
            onOpenChange={(next) => open.set(next)}
            placement="bottom"
            testID="stats-popover"
            trigger={<IconButton icon="info" accessibilityLabel="Turn stats" testID="stats-trigger" />}
          >
            <View class="p-3">
              <UiText size="sm">Pinned stats (press)</UiText>
            </View>
          </Popover>
        }
      >
        <View class="p-3">
          <UiText size="sm">Stats preview (hover)</UiText>
        </View>
      </HoverCard>
      <Caption>Hover previews; a press pins the popover and the hover card stays closed while it is open.</Caption>
    </Row>
  );
}

const PLANS = [
  { value: "plan", label: "Plan first", description: "Write a plan, wait for approval." },
  { value: "build", label: "Build it", description: "Make the change directly." },
  { value: "skip", label: "Skip", description: "Leave this one." },
] as const;

function QuestionDemo() {
  const value = signal<string>("build");
  const rows = new Map<string, ViewRef>();
  return (
    <View class="w-[460px] gap-2">
      <RadioGroup axis="vertical" accessibilityLabel="How should I proceed?" class="gap-1" testID="plan-group">
        {PLANS.map((plan) => (
          <RadioOption
            checked={value() === plan.value}
            class={RADIO_OPTION_CLASS}
            accessibilityLabel={plan.label}
            testID={`plan-${plan.value}`}
            ref={(node) => rows.set(plan.value, node)}
            onSelect={() => value.set(plan.value)}
          >
            <View class="flex-1 flex-row items-start gap-2">
              <RadioIndicator checked={value() === plan.value} />
              <View class="flex-1 gap-1">
                <UiText color={value() === plan.value ? "foreground" : "foreground-muted"}>{plan.label}</UiText>
                <UiText size="sm" color="foreground-muted">
                  {plan.description}
                </UiText>
              </View>
            </View>
          </RadioOption>
        ))}
      </RadioGroup>
      <Row>
        {/* The source focuses the next question's checked option after "Next" (`ref.focus()`). */}
        <Button size="sm" variant="outline" testID="plan-focus" onPress={() => rows.get(value())?.focus()}>
          Focus the answer
        </Button>
        <RadioIndicator checked={false} kind="checkbox" />
        <RadioIndicator checked kind="checkbox" />
        <Caption testID="plan-value">{`answer: ${value()}`}</Caption>
      </Row>
    </View>
  );
}

export function TimelineKitPage() {
  return (
    <View class="gap-6">
      <Section title="Diff fills: diff-add-line / diff-remove-line, changed words diff-*-highlight">
        <DiffSample />
      </Section>
      <Section title="HoverCard disabled while its popover is open">
        <StatsDemo />
      </Section>
      <Section title="RadioGroup: arrow keys move the focus and check (wrapping)">
        <QuestionDemo />
      </Section>
    </View>
  );
}