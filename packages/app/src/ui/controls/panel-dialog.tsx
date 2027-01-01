// The top-anchored panel the pickers share: a 640 pt panel 48 pt below the window's top over a 50 % black
// backdrop. NSH's own dialog does the rest: its fade (200 ms in, ease-out, and out again as it closes) and the
// backdrop, whose presses close it.
import { type JSX, View, windowSize } from "nsh";
import { Dialog as BaseDialog } from "nsh/base";
import { createModalBack, ModalBackProvider } from "../../app/input/modal-back";
import { isAndroid } from "../../app/platform/form-factor";
import { dismissal } from "./dismiss";
import { SHEET_BACKDROP_CLASS } from "../mobile/bottom-sheet";
import { SHADOW_CLASS, SHADOW_ELEVATION } from "../tokens";

/** The room around a centered panel and above a top one (overlay padding, spacing[12] / spacing[6]). */
const TOP_OFFSET = 48;

export interface PanelDialogProps {
  open: boolean;
  /** What screen readers call it (its title). */
  accessibilityLabel: string;
  /**
   * It closed itself: a press on the backdrop, or Android's Back. Set `open` to false here.
   */
  onClose: () => void;
  /** Android's Back, for a panel showing a pushed page (default `onClose`); content can take it through `useBack` too. */
  onBack?: () => void;
  /** It has gone (each closing, whoever closed it). */
  onDismiss?: () => void;
  /** The popup holding the panel (it is the dialog's own view). */
  testID?: string;
  /** The backdrop's test id. */
  backdropTestID?: string;
  /**
   * `"top"` (default): 48 pt below the top, centered, over the app's 0.52 black backdrop (both kinds); `"center"`: centered with 24 pt of room all
   * around, 55 % black.
   */
  placement?: "top" | "center";
  /** Default 640 (top) or 520 (center); at most 92 % of the window (top) or the window less 48 pt (center). */
  width?: number;
  /** A fixed height (the command center's 560); default the content's. At most 80 % (top) or 85 % (center) of the room under the top offset. */
  height?: number;
  /** A `PanelDialogPanel` (keyed per request when each one starts over), or the centered picker's own panel. */
  children?: JSX.Element;
}

/**
 * The layer: shown while `open`, over the whole window, fading in and out (NSH's dialog fade). Put a
 * `PanelDialogPanel` in it. Escape is the content's; a press on the backdrop closes it through `onClose`.
 */
export function PanelDialog(props: PanelDialogProps) {
  const dismiss = dismissal(
    () => props.open,
    () => props.onDismiss?.(),
  );
  const contentBack = createModalBack();
  const centered = () => props.placement === "center";
  const maxHeight = () => Math.max(0, windowSize().height - TOP_OFFSET) * (centered() ? 0.85 : 0.8);
  return (
    <BaseDialog
      open={props.open}
      animation="fade"
      closeOnEscape={false}
      closeOnBackdropPress
      accessibilityLabel={props.accessibilityLabel}
      testID={props.testID}
      backdropTestID={props.backdropTestID}
      backdropClass={SHEET_BACKDROP_CLASS}
      onOpenChange={(event) => {
        if (!event.open) props.onClose();
      }}
      onCancel={() => {
        // The content's keys take Escape, so on Android this is Back, or a backdrop press, which closes in the same turn.
        if (isAndroid) setTimeout(() => props.open && (contentBack.step() ?? props.onBack ?? props.onClose)(), 0);
      }}
      onClose={dismiss.closed}
      class={centered() ? "m-auto" : "mt-12 self-center"}
      style={{
        width: centered() ? Math.min(props.width ?? 520, windowSize().width - TOP_OFFSET) : (props.width ?? 640),
        height: props.height,
        maxWidth: centered() ? undefined : "92%",
        maxHeight: maxHeight(),
      }}
    >
      <ModalBackProvider value={contentBack}>{props.children}</ModalBackProvider>
    </BaseDialog>
  );
}

export interface PanelDialogPanelProps {
  testID?: string;
  accessibilityLabel?: string;
  children?: JSX.Element;
}

/**
 * The panel (`panel`): fills the dialog's popup, `surface0` with a 1 pt `border`, radius 8, shadow lg, clipped.
 */
export function PanelDialogPanel(props: PanelDialogPanelProps) {
  return (
    <View
      class={`min-h-0 shrink grow overflow-hidden rounded-(--radius-dialog-8) border border-border bg-surface0 ${SHADOW_CLASS.lg}`}
      android={{ elevation: SHADOW_ELEVATION.lg }}
      testID={props.testID}
      accessibilityLabel={props.accessibilityLabel}
    >
      {props.children}
    </View>
  );
}
