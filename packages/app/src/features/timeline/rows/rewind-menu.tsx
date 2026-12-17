// The user message's "Rewind to this
// message" menu (a warning header, then conversation / files / both). "Rewind files" stays disabled: OpenCode
// can't rewind files without the conversation. The menu stays open on its pending item until the rewind
// settles; the session action owns the error feedback.
import { type Edges, signal, View } from "nsh";
import { Icon, type IconName, Menu, MenuItem, MenuSeparator, Pressable, rowIconHitSlop, TooltipContent, UiText } from "../../../ui";

type RewindMode = "conversation" | "files" | "both";

const ICONS: Record<RewindMode, IconName> = { conversation: "message-square", files: "file-text", both: "layers" };

const ITEMS = [
  { mode: "conversation", label: "Rewind conversation", testID: "rewind-menu-conversation" },
  { mode: "files", label: "Rewind files", testID: "rewind-menu-files" },
  { mode: "both", label: "Rewind conversation and files", testID: "rewind-menu-both" },
] as const;

export interface RewindMenuProps {
  /** Rewinds to the message: `files` is "Rewind conversation and files". */
  onSelect: (files: boolean) => Promise<void>;
  /** Another session action (a rewind elsewhere) is running: the trigger and items lock. */
  isPending?: boolean;
  /** The press slop for its place in the trailing row's button run; defaults to the shared row-icon rule for an 8 pt gap. */
  hitSlop?: Partial<Edges>;
}

export function RewindMenu(props: RewindMenuProps) {
  const testID = "rewind-menu";
  const open = signal(false);
  const pendingMode = signal<RewindMode | null>(null);
  const locked = () => !!props.isPending || pendingMode() !== null;
  const handleOpenChange = (next: boolean) => {
    if (!next && pendingMode() !== null) return;
    open.set(next);
  };
  const handleSelect = async (mode: RewindMode) => {
    if (locked() || mode === "files") return;
    pendingMode.set(mode);
    try {
      await props.onSelect(mode === "both");
    } catch {
      // The session action owns error feedback; the menu owns pending and open state.
    }
    pendingMode.set(null);
    open.set(false);
  };
  return (
    // `triggerSlot`: centred in the trailing row.
    <View class="self-center">
      <Menu
        open={open()}
        onOpenChange={handleOpenChange}
        placement="bottom"
        align="end"
        minWidth={220}
        trigger={
          <Pressable
            class="group items-center justify-center p-1 disabled:opacity-50"
            disabled={locked()}
            expanded={open()}
            hasPopup
            // The 24 pt box (`p-1` around the 16 pt glyph): its press area reaches the floor, the side toward Copy takes half the trailing row's 8 pt gap.
            hitSlop={props.hitSlop ?? rowIconHitSlop(24, 8)}
            accessibilityLabel="Rewind to this message"
            tooltip={
              <TooltipContent placement="top" align="center" offset={8} delay={250}>
                <UiText size="sm" color="foreground">
                  Rewind to this message
                </UiText>
              </TooltipContent>
            }
            testID={`${testID}-trigger`}
          >
            <Icon name="undo-2" size={16} color={open() ? "foreground" : "foreground-muted"} hoverColor="foreground" />
          </Pressable>
        }
      >
        <View class="px-3 py-2">
          <UiText size="sm" color="foreground-muted">
            This action cannot be undone
          </UiText>
        </View>
        <MenuSeparator />
        {ITEMS.map((item) => (
          <MenuItem
            label={item.label}
            keepOpen
            disabled={item.mode === "files" || (locked() && pendingMode() !== item.mode)}
            description={item.mode === "files" ? "OpenCode cannot rewind files without the conversation." : undefined}
            leading={<Icon name={ICONS[item.mode]} size={16} color="foreground" />}
            pending={pendingMode() === item.mode}
            testID={item.testID}
            onSelect={() => void handleSelect(item.mode)}
          />
        ))}
      </Menu>
    </View>
  );
}