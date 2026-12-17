// One automation in the list:
// the pressable content (padding 16, gap 4, `surface2` while pressed) with the name (`base` semibold,
// two lines) and status badge, the trigger (`sm`), the action (`sm` muted, " · host" across hosts) and the
// run facts (row, wrap, 16 × 4 gaps, 4 above); then a 32 pt `ellipsis` menu (width 220, end) for hosts
// that allow managing automations.
import { type Edges, signal, View } from "nsh";
import {
  canManageAutomation,
  describeAction,
  describeTrigger,
  formatRunTime,
  hostAutomations,
  outcomeLabels,
  statusLabels,
} from "../../core/ext";
import { confirmDialog, cx, Icon, Menu, MenuItem, MenuSeparator, Pressable, StatusBadge, UiText } from "../../ui";
import { verticalHitSlop } from "../../ui/controls/hit-slop";
import { controlSizing, type ControlSizing } from "../../ui/mobile/sizing";
import { isCompact } from "../../app/platform/form-factor";
import { refreshPoolResume, type AutomationRow } from "./model";

/**
 * The row action is 44 pt below the sm breakpoint and 32 pt from it (`sm:size-8`); a 32 pt frame lifts its vertical sides to
 * 44 on touch. `isCompact` breaks at md (600 pt), so the 600-640 pt band takes 6 pt of extra slop on its 44 pt frame.
 */
export function automationActionHitSlop(compact: boolean = isCompact(), sizing: ControlSizing = controlSizing()): Partial<Edges> {
  return verticalHitSlop(compact ? 44 : 32, sizing);
}

export function AutomationListRow(props: {
  row: AutomationRow;
  showHost: boolean;
  first: boolean;
  onOpen: () => void;
  onError: (error: Error | null) => void;
}) {
  const automation = () => props.row.automation;
  const host = () => props.row.host;
  const pending = signal(false);
  const menuOpen = signal(false);
  const target = () => {
    const action = automation().action;
    return action.type === "prompt" && action.to?.session ? host().store.session(action.to.session) : undefined;
  };
  const manage = () => host().connected && canManageAutomation(host().store);
  const cadenceAction = () => (automation().status === "active" ? "pause" : "resume");
  const change = async (operation: "pause" | "resume" | "delete") => {
    const target = host().store;
    const { id, sessionID } = automation();
    const store = hostAutomations(target);
    props.onError(null);
    pending.set(true);
    try {
      if (operation === "pause") await store.pause(id);
      else if (operation === "resume") await store.resume(id);
      else await store.remove(id);
    } catch (error) {
      props.onError(error instanceof Error ? error : new Error(String(error)));
    } finally {
      refreshPoolResume(target, sessionID);
      pending.set(false);
    }
  };
  const time = (value: number | undefined, empty: string) =>
    value === undefined ? empty : formatRunTime(value, automation().tz);
  return (
    <View class={cx("flex-row items-start", !props.first && "border-t border-border")} testID={`automation-item-${automation().id}`}>
      <Pressable
        role="button"
        accessibilityLabel={`View automation ${automation().name}`}
        testID={`automation-row-${automation().id}`}
        highlight="surface2"
        focusRing="inside"
        class="min-w-0 flex-1 gap-1 p-4"
        onPress={props.onOpen}
      >
        <View class="flex-row items-center justify-between gap-2">
          <UiText size="base" weight="semibold" numberOfLines={2} class="shrink">
            {automation().name}
          </UiText>
          <StatusBadge
            label={statusLabels[automation().status]}
            variant={automation().status === "active" ? "success" : "muted"}
          />
        </View>
        <UiText size="sm">{describeTrigger(automation().trigger, automation().tz)}</UiText>
        <UiText size="sm" color="foreground-muted">
          {`${describeAction(automation(), target()?.title)}${props.showHost ? ` · ${host().serverName}` : ""}`}
        </UiText>
        <View class="mt-1 flex-row flex-wrap gap-x-4 gap-y-1">
          <UiText size="sm" color="foreground-muted">{`Runs: ${automation().runCount}`}</UiText>
          <UiText size="sm" color="foreground-muted">{`Next: ${time(automation().nextDueAt, "—")}`}</UiText>
          <UiText size="sm" color="foreground-muted">
            {`Last: ${time(automation().lastRunAt, "—")}${automation().lastOutcome ? ` · ${outcomeLabels[automation().lastOutcome!]}` : ""}`}
          </UiText>
          <UiText size="sm" color="foreground-muted">{`Expires: ${time(automation().expires, "Never")}`}</UiText>
        </View>
      </Pressable>
      <If when={manage()}>
        <Menu
          align="end"
          width={220}
          open={menuOpen()}
          onOpenChange={(next) => menuOpen.set(next)}
          testID={`automation-menu-content-${automation().id}`}
          trigger={
            <View
              role="button"
              focusable
              accessibilityLabel={`Actions for ${automation().name}`}
              testID={`automation-menu-${automation().id}`}
              hitSlop={automationActionHitSlop(isCompact())}
              class="mr-2 mt-2 size-11 items-center justify-center rounded-(--radius-small) sm:size-8"
            >
              <Icon name="dots" size={18} color="foreground-muted" />
            </View>
          }
        >
          <MenuItem label="View automation" testID={`automation-view-${automation().id}`} onSelect={props.onOpen} />
          <If when={automation().status !== "done"}>
            <MenuItem
              label={cadenceAction() === "pause" ? "Pause automation" : "Resume automation"}
              disabled={pending()}
              testID={`automation-${cadenceAction()}-${automation().id}`}
              onSelect={() => void change(cadenceAction())}
            />
          </If>
          <MenuSeparator />
          <MenuItem
            label="Delete automation"
            destructive
            disabled={pending()}
            testID={`automation-delete-${automation().id}`}
            onSelect={async () => {
              const name = automation().name;
              if (
                await confirmDialog({
                  title: "Delete automation",
                  message: `Delete "${name}"? This cannot be undone.`,
                  confirmLabel: "Delete",
                  destructive: true,
                })
              )
                void change("delete");
            }}
          />
        </Menu>
      </If>
    </View>
  );
}