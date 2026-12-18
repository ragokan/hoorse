// An Automations row: the name with its state at the right, under it when it runs ("every 5 min · next 2:35 PM"), and the
// last and smallest line for what the card's reader may not guess: that it wakes this session, and whose it is when this
// session did not create it. Pressing it opens the Automations screen; the row has no controls of its own.
import { View, type JSX } from "nsh";
import { statusLabels } from "../../core/ext";
import { nowMinute } from "../../core";
import { Icon, Pressable, cx } from "../../ui";
import { whenLine, type WorkAutomation } from "./automations";
import { WorkText, WorkTooltip } from "./text";

const TABULAR = { fontVariant: ["tabular-nums" as const] };

export function AutomationRow(props: {
  item: WorkAutomation;
  /** The title of the session that created it, when it is not the card's. */
  creator?: string;
  touch: boolean;
  onOpen: () => void;
}): JSX.Element {
  const automation = () => props.item.automation;
  const touch = () => props.touch;
  const active = () => automation().status === "active";
  const when = () => whenLine(automation(), nowMinute());
  /** The last line: "wakes this session", and "by <title>" for a subagent's or another session's. */
  const note = () => {
    const parts: string[] = [];
    if (props.item.wakes) parts.push("wakes this session");
    if (props.item.origin !== "own") parts.push(`by ${props.creator || "another session"}`);
    return parts.join(" · ");
  };
  const label = () => [automation().name, statusLabels[automation().status], when(), note()].filter(Boolean).join(", ");
  return (
    <Pressable
      class={cx(
        "flex-row items-start gap-[8px] rounded-(--radius-control) px-[8px] hover:bg-interaction-highlight active:bg-interaction-highlight",
        touch() ? "min-h-[44px] py-[10px]" : "min-h-[28px] py-[5px]",
      )}
      focusRing="inside"
      accessibilityLabel={label()}
      testID={`work-automation-${automation().id}`}
      tooltip={touch() ? undefined : <WorkTooltip label={label()} />}
      onPress={() => props.onOpen()}
    >
      <View class="w-[14px] shrink-0 items-center justify-center" style={{ height: touch() ? 22 : 19 }}>
        <Icon name="calendar-clock" size={14} color={active() ? "foreground-secondary" : "foreground-muted"} />
      </View>
      <View class="min-w-0 flex-1 flex-col">
        <WorkText
          size={touch() ? "base" : "sm"}
          color={active() ? "foreground-unselected" : "foreground-muted"}
          numberOfLines={1}
          testID={`work-automation-name-${automation().id}`}
        >
          {automation().name}
        </WorkText>
        <WorkText size={touch() ? "sm" : "xs"} color="foreground-muted" numberOfLines={2} testID={`work-automation-when-${automation().id}`}>
          {when()}
        </WorkText>
        <If when={note()}>
          {(line) => (
            <WorkText size="xs" color="foreground-muted" numberOfLines={1} testID={`work-automation-note-${automation().id}`}>
              {line()}
            </WorkText>
          )}
        </If>
      </View>
      <WorkText
        size={touch() ? "sm" : "xs"}
        color="foreground-muted"
        numberOfLines={1}
        style={TABULAR}
        testID={`work-automation-state-${automation().id}`}
      >
        {statusLabels[automation().status]}
      </WorkText>
    </Pressable>
  );
}
