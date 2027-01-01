import { computed, createAnimatedValue, Easing, type JSX, safeArea, Scroll, View, windowSize } from "nsh";
import { AlertDialog, Dialog as BaseDialog } from "nsh/base";
import { Icon, type IconName } from "../icons/Icon";
import { MOTION } from "../motion";
import { UiText } from "../text";
import { Button } from "./button";
import { dismissal } from "./dismiss";
import { floorSlop } from "./hit-slop";
import { controlSizing, type ControlSizing } from "../mobile/sizing";
import { cx } from "./shared";
import { isAndroid, isCompact, isNative } from "../../app/platform/form-factor";
import { createModalBack, ModalBackProvider } from "../../app/input/modal-back";
import { useOverlayKeys, type OverlayKeyClaim } from "../../app/input/overlay-keys";
import { BottomSheet, BottomSheetScroll, DEFAULT_SHEET_SNAP_POINTS, SHEET_BACKDROP_CLASS, SHEET_BACKDROP_OPACITY, type SnapPoint } from "../mobile/bottom-sheet";

/** Dialog widths: the sheet's 520. */
export const DIALOG_MAX_WIDTH = { default: 520 } as const;

export interface DialogProps {
  open: boolean;
  /** Override the default modal key claim, or pass false if the caller owns the claim. */
  overlayClaim?: OverlayKeyClaim | false;
  /** The user asked to close it (Escape, the backdrop, the close button). */
  onClose: () => void;
  /**
   * It has gone, its exit finished: navigate or open the
   * next surface here rather than in `onClose`. Each closing calls it once, whoever closed it.
   */
  onDismiss?: () => void;
  title: string;
  /** Under the title (a muted line). */
  subtitle?: string | JSX.Element;
  /** Icon actions before the close button. */
  actions?: JSX.Element;
  /**
   * The title keeps its text's width and the actions shrink to what is left: a short title beside actions holding a
   * label that can truncate (the Usage modal's host filter). Otherwise the title takes what the actions leave.
   */
  actionsYieldToTitle?: boolean;
  /**
   * The header's search row, under the title inside the bordered header: pass `<SearchInput variant="sheet" … />`
   * (16 pt muted glyph, gap 8, padding 0 24 12).
   */
  search?: JSX.Element;
  /** The footer row (buttons), between a top border; `footerAlign` places them. */
  footer?: JSX.Element;
  /** The footer is rendered as given, without `DialogFooter`'s border and padding (a picker's own footer row). */
  footerFlush?: boolean;
  /** `between` (default) or `end` in a row; `stack`: a column stretched across, 12 apart. */
  footerAlign?: "between" | "end" | "stack";
  /** Card max width (default 520). */
  maxWidth?: number;
  /** The card's fixed height, still at most 85 % of the window. */
  height?: number;
  /**
   * The content scrolls in the card (default true). `false`: the children are laid out in a shrinking column and
   * scroll themselves (a picker's own list).
   */
  scroll?: boolean;
  /**
   * Escape, a backdrop press and a swipe close it (default true). `false` keeps it open: `nsh/base` closes a dialog the
   * user dismissed whatever `open` says, so refusing in `onClose` is not enough (`FormDialog` while pending).
   */
  dismissible?: boolean;
  /** Content padding and gap off (lists that run edge to edge). */
  flush?: boolean;
  /** Compact layout: the heights the sheet rests at (default `["65%", "90%"]`, `AdaptiveModalSheet`'s). */
  snapPoints?: SnapPoint[];
  /**
   * Compact layout: the sheet fits its content, header included, up to 80 % of the window, and scrolls as one
   * (`fitContent`), the footer pinned under it; the keyboard lifts it whole. A short form (`RenameDialog`) then
   * stands on the keyboard with no empty space above its actions.
   */
  fitContent?: boolean;
  /** Compact layout: leave a raised software keyboard up as it opens (its own field raises it). */
  keepsKeyboard?: boolean;
  testID?: string;
  children?: JSX.Element;
}

/**
 * The app's modal: the card below in a wide window, a bottom
 * sheet in the compact layout (below 600 pt: phones, an iPad in a narrow split; never the Mac).
 */
export function Dialog(props: DialogProps) {
  return (
    <If when={isCompact()} else={<CardDialog dialog={props} />}>
      <SheetDialog dialog={props} />
    </If>
  );
}

/**
 * The compact modal: a bottom sheet at
 * `snapPoints` (65 % and 90 % of the window) over the 0.52 black backdrop, gorhom's handle, `surface0` with 28 pt top
 * corners; the card's header, the content scrolling in what shows (padding 24, gap 16, no indicator, taps reach
 * its controls while the keyboard is up) and the footer at the bottom of what shows (the bottom sheet's visible frame).
 * `fitContent`: one scroller, header included, as tall as its content up to 80 % of the window, the footer under it.
 */
function SheetDialog(p: { dialog: DialogProps }) {
  const props = p.dialog;
  const footer = computed(() => props.footer);
  const dismiss = dismissal(
    () => props.open,
    () => props.onDismiss?.(),
  );
  // A footerless list scrolls behind the bar and clears it at the end of its content (`padScrollContent`).
  const padsScroll = () => props.scroll !== false && !footer();
  return (
    <BottomSheet
      open={props.open}
      overlayClaim={props.overlayClaim}
      onClose={props.onClose}
      onDismiss={dismiss.closed}
      snapPoints={props.fitContent ? undefined : (props.snapPoints ?? DEFAULT_SHEET_SNAP_POINTS)}
      header={props.fitContent ? undefined : <DialogHeader dialog={props} />}
      backdropOpacity={SHEET_BACKDROP_OPACITY}
      dismissible={props.dismissible !== false}
      keepsKeyboard={props.keepsKeyboard}
      padBottom={!padsScroll()}
      footer={footer() && !props.fitContent ? (props.footerFlush ? footer() : <DialogFooter dialog={props} footer={footer()} />) : undefined}
      accessibilityLabel={props.title}
      testID={props.testID}
    >
      <If
        when={!props.fitContent}
        else={
          <>
            <BottomSheetScroll padBottom={!footer()}>
              <DialogHeader dialog={props} />
              <View class={props.flush ? "" : "p-6 gap-4"}>{props.children}</View>
            </BottomSheetScroll>
            <If when={footer()}>
              <View style={{ paddingBottom: safeArea().bottom }}>
                <DialogFooter dialog={props} footer={footer()} />
              </View>
            </If>
          </>
        }
      >
        <If when={props.scroll !== false} else={<View class={cx("min-h-0 flex-1", !props.flush && "p-6 gap-4")}>{props.children}</View>}>
          <BottomSheetScroll fill padBottom={padsScroll()} contentClass={cx("grow", !props.flush && "p-6 gap-4")}>
            {props.children}
          </BottomSheetScroll>
        </If>
      </If>
    </BottomSheet>
  );
}

/**
 * The card's cap: 85 % of the window on the Mac; on an iPad 85 % of the window less the backdrop's 24 pt of room
 * above and below. In points: NSH's dialog popup ignores a percentage `maxHeight`, which would push the footer
 * of a long dialog off screen.
 */
function cardMaxHeight(): number {
  return Math.max(0, windowSize().height - (isNative ? 48 : 0)) * 0.85;
}

/**
 * The desktop modal: the app's 0.52 black backdrop with 24 pt of room, a
 * `surface1` card (radius 12, the cards' `border-accent` ring over the page, max width 520, max height 85 %), a header (padding
 * 24×16, title `base` medium, a 16 pt close button with 8 pt padding, radius 8), scrolling content (padding
 * 24, gap 16) and a footer (padding 24×12, a `border` hairline above, gap 8). The card eases in from 4 pt up over
 * 160 ms; the backdrop fades.
 */
function CardDialog(p: { dialog: DialogProps }) {
  const props = p.dialog;
  useOverlayKeys(() => props.open && props.overlayClaim !== false, () => props.overlayClaim || { modal: true });
  const y = createAnimatedValue(MOTION.dialogOffsetY);
  const width = () => Math.min(props.maxWidth ?? DIALOG_MAX_WIDTH.default, windowSize().width - 48);
  const dismiss = dismissal(
    () => props.open,
    () => props.onDismiss?.(),
  );
  const contentBack = createModalBack();
  return (
    <BaseDialog
      open={props.open}
      animation="fade"
      accessibilityLabel={props.title}
      role="dialog"
      testID={props.testID}
      onOpen={() => {
        y.set(MOTION.dialogOffsetY);
        void y.timing(0, { duration: MOTION.dialogOpen, easing: Easing.bezier(0, 0, 0.58, 1) });
      }}
      onOpenChange={(e) => {
        if (!e.open) props.onClose();
      }}
      onClose={dismiss.closed}
      closeOnEscape={props.dismissible !== false && !contentBack.step()}
      closeOnBackdropPress={props.dismissible !== false}
      closeOnSwipe={props.dismissible !== false}
      onCancel={() => {
        // Android's Back with a step of the content's, or a backdrop press, which closes in the same turn (PanelDialog).
        if (isAndroid) setTimeout(() => props.open && contentBack.step()?.(), 0);
      }}
      backdropClass={SHEET_BACKDROP_CLASS}
      class="m-auto overflow-hidden rounded-(--radius-container) border border-border-accent-over-page bg-surface1"
      style={{ width: width(), maxHeight: cardMaxHeight(), height: props.height, translate: [0, y] }}
    >
      <ModalBackProvider value={contentBack}>
        <DialogContent dialog={props} />
      </ModalBackProvider>
    </BaseDialog>
  );
}

/**
 * The card's header, content and footer, made each time `nsh/base` shows the dialog. Each read of a JSX prop
 * builds it again (an `If`'s value accessor reads it again too), so the element props are read once here.
 */
function DialogContent(p: { dialog: DialogProps }) {
  const props = p.dialog;
  const footer = computed(() => props.footer);
  return (
    <>
      <DialogHeader dialog={props} />
      <If
        when={props.scroll !== false}
        else={<View class={cx("min-h-0 shrink", props.height !== undefined && "flex-1", !props.flush && "p-6 gap-4")}>{props.children}</View>}
      >
        <Scroll class="shrink" contentClass={props.flush ? "" : "p-6 gap-4"} keyboardShouldPersistTaps="handled">
          {props.children}
        </Scroll>
      </If>
      <If when={footer()}>{props.footerFlush ? footer() : <DialogFooter dialog={props} footer={footer()} />}</If>
    </>
  );
}

/** The 32 pt Close frame takes 6 pt of slop a side on touch (44); the Mac's 32 already passes 28. */
export function dialogCloseHitSlop(sizing: ControlSizing = controlSizing()): number {
  return floorSlop(32, sizing);
}

/** The header (`SheetHeaderView`): the title and subtitle, the actions, the close button, the search row. */
function DialogHeader(p: { dialog: DialogProps }) {
  const props = p.dialog;
  const subtitle = computed(() => props.subtitle);
  const actions = computed(() => props.actions);
  const search = computed(() => props.search);
  return (
    <View class="border-b border-border">
      <View class="flex-row items-center gap-2 px-6 py-4">
        <View class={props.actionsYieldToTitle ? "shrink-0 grow gap-1" : "min-w-0 flex-1 gap-1"}>
          <UiText size="base" weight="medium" numberOfLines={2}>
            {props.title}
          </UiText>
          <If when={subtitle()}>
            <If when={typeof subtitle() === "string"} else={subtitle() as JSX.Element}>
              <UiText size="sm" color="foreground-muted">
                {subtitle() as string}
              </UiText>
            </If>
          </If>
        </View>
        <If when={actions()}>
          <View class={cx("flex-row items-center gap-2", props.actionsYieldToTitle && "min-w-0 shrink")}>{actions()}</View>
        </If>
        <View
          role="button"
          accessibilityLabel="Close"
          testID={props.testID ? `${props.testID}-close` : undefined}
          class="group rounded-(--radius-control) p-2"
          hitSlop={dialogCloseHitSlop()}
          onPress={props.onClose}
        >
          <Icon name="x" size={16} color="foreground-muted" class="group-active:tint-foreground" />
        </View>
      </View>
      <If when={search()}>{search()}</If>
    </View>
  );
}

/** The footer row (`footer`): padding 24×12, a `surface2` line above, the actions placed by `footerAlign`. */
function DialogFooter(p: { dialog: DialogProps; footer: JSX.Element }) {
  const props = p.dialog;
  return (
    <View
      class={cx(
        "border-t border-border px-6 py-3",
        props.footerAlign === "stack"
          ? "flex-col items-stretch justify-start gap-3"
          : cx("flex-row items-center gap-2", props.footerAlign === "end" ? "justify-end" : "justify-between"),
      )}
    >
      {p.footer}
    </View>
  );
}

export interface FormDialogSubmit {
  label: string;
  /** Replaces the label while `pending`. Without it the button shows a spinner instead. */
  pendingLabel?: string;
  onPress: () => void;
  disabled?: boolean;
  variant?: "default" | "destructive";
  leftIcon?: IconName;
  testID?: string;
  accessibilityLabel?: string;
}

export interface FormDialogCancel {
  /** Default "Cancel". */
  label?: string;
  /** Defaults to `onClose`. */
  onPress?: () => void;
  testID?: string;
  accessibilityLabel?: string;
}

export interface FormDialogProps extends Omit<DialogProps, "footer" | "footerAlign"> {
  submit: FormDialogSubmit;
  /** `false` leaves only the submit action; the header's close button still closes. */
  cancel?: FormDialogCancel | false;
  /** A submission is in flight: the actions disable and nothing closes the dialog (Escape, the backdrop, Close). */
  pending?: boolean;
  /** The last attempt's failure, shown above the actions (`sm`, `destructive-text`, an alert). */
  error?: string | null;
  errorTestID?: string;
}

/**
 * A form in a `Dialog`: it owns the footer, the last attempt's failure, then Cancel
 * (secondary) and the submit action (default or destructive) sharing the width, 12 apart. While `pending`, Escape,
 * the backdrop and Close leave it open.
 */
export function FormDialog(props: FormDialogProps) {
  const close = () => {
    if (!props.pending) props.onClose();
  };
  const cancel = () => (props.cancel === false ? null : (props.cancel ?? {}));
  const cancelPress = () => {
    if (props.pending) return;
    const action = cancel();
    (action?.onPress ?? props.onClose)();
  };
  const showsPendingLabel = () => props.pending === true && props.submit.pendingLabel !== undefined;
  return (
    <Dialog
      {...props}
      onClose={close}
      dismissible={props.dismissible !== false && !props.pending}
      footerAlign="stack"
      footer={
        <>
          <If when={props.error}>
            <UiText size="sm" color="destructive-text" role="alert" testID={props.errorTestID}>
              {props.error}
            </UiText>
          </If>
          <View class="flex-row gap-3">
            <If when={cancel()}>
              {(action) => (
                <Button
                  class="flex-1"
                  variant="secondary"
                  onPress={cancelPress}
                  disabled={props.pending}
                  accessibilityLabel={action().accessibilityLabel}
                  testID={action().testID}
                >
                  {action().label ?? "Cancel"}
                </Button>
              )}
            </If>
            <Button
              class="flex-1"
              variant={props.submit.variant ?? "default"}
              onPress={() => props.submit.onPress()}
              disabled={props.pending || props.submit.disabled}
              loading={props.pending === true && !showsPendingLabel()}
              leftIcon={props.submit.leftIcon}
              accessibilityLabel={props.submit.accessibilityLabel}
              testID={props.submit.testID}
            >
              {showsPendingLabel() ? props.submit.pendingLabel! : props.submit.label}
            </Button>
          </View>
        </>
      }
    />
  );
}

export interface ConfirmDialogInput {
  title: string;
  message?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /** The confirm button takes the platform's destructive look and place (red on iOS and Android). */
  destructive?: boolean;
}

/**
 * Asks the user to confirm in the platform's own alert (NSAlert, UIAlertController, a Material dialog): resolves
 * `true` for the confirm button, `false` for cancel, Escape, Android's back button or a press outside. The system
 * keeps its own queue and stands in front of the whole app, so a question stays up when the page behind it changes.
 */
export async function confirmDialog(input: ConfirmDialogInput): Promise<boolean> {
  const { action } = await AlertDialog.show({
    title: input.title,
    description: input.message,
    actions: [
      { id: "cancel", label: input.cancelLabel ?? "Cancel", role: "cancel" },
      { id: "confirm", label: input.confirmLabel ?? "Confirm", role: input.destructive ? "destructive" : "default" },
    ],
    closeOnEscape: true,
    closeOnBackdropPress: true,
  });
  return action === "confirm";
}
