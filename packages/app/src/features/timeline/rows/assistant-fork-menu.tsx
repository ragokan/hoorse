// The turn footer's "Fork chat
// from here" menu. "Fork to a new session" forks the session through the reply (OpenCode's own fork); "Fork
// with transcript" opens a new-session draft with the conversation attached as "Chat history.txt". Choosing
// closes the menu; the trigger locks until the fork settles.
import { type Edges, signal, View } from "nsh";
import { Icon, Menu, MenuItem, Pressable, TooltipContent, UiText } from "../../../ui";
import { rowIconHitSlop } from "../../../ui/controls/hit-slop";

export type AssistantForkMode = "native" | "transcript";

export interface AssistantForkMenuProps {
  onFork: (mode: AssistantForkMode) => Promise<void> | void;
  /** A session action is running: the items lock (the trigger stays enabled). */
  isForkPending?: boolean;
  /** The press slop for its place in the footer's button run; defaults to the shared row-icon rule for a 2 pt gap. */
  hitSlop?: Partial<Edges>;
  testID?: string;
}

export function AssistantForkMenu(props: AssistantForkMenuProps) {
  const testID = () => props.testID ?? "assistant-fork-menu";
  const open = signal(false);
  const pendingMode = signal<AssistantForkMode | null>(null);
  const locked = () => pendingMode() !== null;
  const itemsDisabled = () => locked() || !!props.isForkPending;
  const handleOpenChange = (next: boolean) => {
    if (!next && locked()) return;
    open.set(next);
  };
  const handleSelect = async (mode: AssistantForkMode) => {
    if (itemsDisabled()) return;
    open.set(false);
    pendingMode.set(mode);
    try {
      await props.onFork(mode);
    } finally {
      pendingMode.set(null);
      open.set(false);
    }
  };
  // `ICON_SIZE.sm` (14), `foreground` in the items.
  const forkIcon = () => <Icon name="split" size={14} color="foreground" />;
  return (
    <View class="self-center">
      <Menu compactMode="sheet"
        open={open()}
        onOpenChange={handleOpenChange}
        placement="bottom"
        align="start"
        minWidth={220}
        trigger={
          <Pressable
            class="group items-center justify-center p-[5px] disabled:opacity-50"
            disabled={locked()}
            expanded={open()}
            hasPopup
            accessibilityLabel="Fork chat from here"
            tooltip={
              <TooltipContent placement="top" align="center" offset={8} delay={250}>
                <UiText size="sm" color="foreground">
                  Fork chat from here
                </UiText>
              </TooltipContent>
            }
            testID={`${testID()}-trigger`}
            hitSlop={props.hitSlop ?? rowIconHitSlop(24, 2)}
          >
            <Icon name="split" size={14} color={open() ? "foreground" : "foreground-muted"} hoverColor="foreground" />
          </Pressable>
        }
      >
        <MenuItem
          label="Fork to a new session"
          leading={forkIcon()}
          disabled={itemsDisabled()}
          pending={pendingMode() === "native"}
          testID={`${testID()}-new-agent`}
          onSelect={() => void handleSelect("native").catch(() => undefined)}
        />
        <MenuItem
          label="Fork with transcript"
          leading={forkIcon()}
          disabled={itemsDisabled()}
          pending={pendingMode() === "transcript"}
          testID={`${testID()}-transcript`}
          onSelect={() => void handleSelect("transcript").catch(() => undefined)}
        />
      </Menu>
    </View>
  );
}