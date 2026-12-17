// The Status picker (docs/board.md § Item page): the item's project Status as a menu of the project's options. The pick shows at
// once and goes to GitHub; a refusal puts the old value back and leaves an Alert until dismissed. Without write access the
// control stays, disabled, and says why in its tooltip and accessibility hint (docs/design.md, states).
import { linkedSignal, signal, untracked, View } from "nsh";
import type { BoardItemProject } from "@hoorse/protocol/board";
import { useCore } from "../../../core";
import { Alert, Button, Icon, Menu, MenuItem, Pressable, StatusDot, TooltipContent, UiText } from "../../../ui";
import { cx } from "../../../ui/controls/shared";
import { sizingClass } from "../../../ui/mobile/sizing";
import { statusColor } from "../project/model";
import { setProjectStatus, statusBlock } from "./writes";

const TRIGGER_CLASS = `flex-row items-center gap-2 rounded-(--radius-control) border border-border px-2 ${sizingClass("min-h", { touch: 44, pointer: 28 })}`;

export function StatusPicker(props: { hostId: string; itemRef: string; project: BoardItemProject }) {
  const core = useCore();
  // The pick shows at once; a later read that differs from the last one replaces it.
  const shown = linkedSignal<string | null>(() => props.project.option);
  const pending = signal(false);
  const failure = signal<string | null>(null);
  const blocked = () => statusBlock(props.project);
  const current = () => props.project.options.find((option) => option.id === shown());

  async function pick(optionId: string) {
    const host = core.host(props.hostId);
    const before = untracked(shown);
    if (optionId === before || untracked(pending)) return;
    if (!host) {
      failure.set("The host is not connected.");
      return;
    }
    shown.set(optionId);
    pending.set(true);
    failure.set(null);
    const result = await setProjectStatus(host, props.project, optionId);
    pending.set(false);
    if (!result.ok) {
      shown.set(before);
      failure.set(result.reason);
    }
  }

  const label = () => (
    <>
      <StatusDot color={statusColor(current()?.color)} size={8} />
      <UiText size="base" weight="book" numberOfLines={1} class="shrink">
        {current()?.name ?? "No Status"}
      </UiText>
    </>
  );
  return (
    <View class="gap-2" testID="board-status">
      <If
        when={blocked()}
        else={
          <Menu
            align="start"
            compactMode="sheet"
            sheetTitle={props.project.title}
            testID="board-status-menu"
            trigger={
              <Pressable
                class={TRIGGER_CLASS}
                accessibilityLabel={`Status: ${current()?.name ?? "No Status"}`}
                hasPopup
                busy={pending()}
                testID="board-status-picker"
              >
                {label()}
                <Icon name="chevron-down" size={14} color="foreground-muted" />
              </Pressable>
            }
          >
            <Each of={props.project.options}>
              {(option) => (
                <MenuItem
                  label={option().name}
                  leading={<StatusDot color={statusColor(option().color)} size={8} />}
                  checkColumn
                  selected={shown() === option().id}
                  testID={`board-status-option-${option().id}`}
                  onSelect={() => void pick(option().id)}
                />
              )}
            </Each>
          </Menu>
        }
      >
        {(reason) => (
          <Pressable
            class={cx(TRIGGER_CLASS, "opacity-50")}
            disabled
            accessibilityLabel={`Status: ${current()?.name ?? "No Status"}`}
            accessibilityHint={reason()}
            tooltip={<TooltipContent label={reason()} placement="bottom" offset={8} />}
            testID="board-status-picker"
          >
            {label()}
          </Pressable>
        )}
      </If>
      <If when={failure()}>
        {(message) => (
          <Alert variant="error" size="sm" title="Couldn't change the Status" description={message()} testID="board-status-error">
            <Button variant="outline" size="sm" onPress={() => failure.set(null)} testID="board-status-error-dismiss">
              Dismiss
            </Button>
          </Alert>
        )}
      </If>
    </View>
  );
}
