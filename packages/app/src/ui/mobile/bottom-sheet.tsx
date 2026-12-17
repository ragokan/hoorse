// Bottom sheets: the isolated bottom sheet modal (IsolatedBottomSheetModal, useIsolatedBottomSheetVisibility,
// SheetVisibleFrame, the Back and Escape handling), with the compact sheet's look (`SheetBackground`,
// `SheetHandle`, the 0.52 backdrop). Built on
// `nsh/base`'s Sheet, which brings the slide, the backdrop's fade, detents, the drag down to close, the
// keyboard lift, Escape and Android Back natively.
import { computed, context, effect, Keyboard, keyboardFrame, PanResponder, type JSX, type PanResponderInstance, safeArea, Scroll, signal, untracked, View, windowSize } from "nsh";
import { Sheet as BaseSheet, type SheetDetent } from "nsh/base";
import { isNative } from "../../app/platform/form-factor";
import { useOverlayKeys, type OverlayKeyClaim } from "../../app/input/overlay-keys";
import { cx } from "../controls/shared";

/** A gorhom snap point: a share of the window's height (`"65%"`) or a height in points. */
export type SnapPoint = `${number}%` | number;

/** The one height a sheet takes when it shows a whole pane. */
export const FULL_SHEET_SNAP_POINTS: SnapPoint[] = ["92%"];
/** `AdaptiveModalSheet`'s default snap points. */
export const DEFAULT_SHEET_SNAP_POINTS: SnapPoint[] = ["65%", "90%"];
/** The backdrop of the app's sheets and menus: the mockup's `.scrim`, black at 52 %. */
export const SHEET_BACKDROP_OPACITY = 0.52;
/** A content-sized sheet's cap: 80 % of the window (`maxDynamicContentSize={windowHeight * 0.8}`). */
export const FIT_CONTENT_MAX_HEIGHT = 0.8;
/** The handle bar: 40 × 5 pt, radius 3, `foreground` at 22 % (the mockup's handle). A menu's pinned grabber and the tool sheet's bar take it too (presentation.tsx). */
export const SHEET_HANDLE_BAR_CLASS = "h-[5px] w-[40px] self-center rounded-(--radius-legacy-3) bg-foreground/22";
/** The grabber: 10 pt above and below the 5 pt bar, a 25 pt band. */
export const SHEET_GRABBER_CLASS = `my-[10px] ${SHEET_HANDLE_BAR_CLASS}`;
/** The sheet's panel: `surface0` under 12 pt top corners and a 1 pt top hairline (`border-accent`, the mockup's ring). Menus and pickers take it too (presentation.tsx). */
export const SHEET_SURFACE_CLASS = "rounded-t-(--radius-container) border-t border-border-accent bg-surface0";

/** A snap point's height on a window `windowHeight` tall (gorhom measures shares against its container, the window). */
export function snapPointHeight(point: SnapPoint, windowHeight: number): number {
  if (typeof point === "number") return point;
  return Math.round((parseFloat(point) / 100) * windowHeight);
}

export interface BottomSheetProps {
  /** Shown: the owner's wish (`visible`). */
  open: boolean;
  /** Override the default modal key claim, or pass false if the caller owns the claim. */
  overlayClaim?: OverlayKeyClaim | false;
  /**
   * Closing was asked for: a press on the backdrop, a drag down past the lowest snap point, Escape or Android
   * Back (unless `backEnabled`). The owner sets `open` false (`onClose`).
   */
  onClose: () => void;
  /** It came in. */
  onOpen?: () => void;
  /** It has gone, whoever closed it (gorhom's `onDismiss`): open the next surface or navigate here. */
  onDismiss?: () => void;
  /**
   * The heights it rests at, ascending (gorhom's `snapPoints`: `"65%"` of the window or points); a drag moves it
   * between them. None: it fits its content (gorhom's dynamic sizing) up to `maxHeight`.
   */
  snapPoints?: SnapPoint[];
  /** The snap point it opens at (gorhom's `index`, default 0, the lowest). */
  index?: number;
  /** A content-sized sheet's cap in points (`maxDynamicContentSize`; default 80 % of the window). */
  maxHeight?: number;
  /**
   * The backdrop: black at this opacity (the app's sheets and menus: `SHEET_BACKDROP_OPACITY`), and a press on it closes the
   * sheet. None: a clear backdrop that keeps it open (gorhom without a `backdropComponent`).
   */
  backdropOpacity?: number;
  /** A drag down past the lowest snap point closes it (`enablePanDownToClose`, default true). */
  closeOnSwipe?: boolean;
  /**
   * A drag on the content pans the sheet (default true). False
   * (`enableContentPanningGesture={false}`: the side-panel sheet, the native dialog, a full-page
   * menu): only the grabber — and the header, which stays outside the claim — pans it, so a
   * downward drag on the body no longer moves or closes it. The claim is a pan responder on the
   * content wrapper: it holds wherever responders arbitrate (headless, the web, the desktop);
   * on iOS and Android the native sheet still takes a content drag (ui README known gaps).
   */
  contentPan?: boolean;
  /**
   * The sheet's header row, above the claimed content: a drag on it still pans the sheet,
   * while the body below it does not. With snap points it sits in the visible frame above
   * the body; content-sized, above the claimed content.
   */
  header?: JSX.Element;
  /**
   * The user can close it (default true). `false` keeps it open against the backdrop, a drag, Escape and Back:
   * `nsh/base` closes a sheet the user dismissed whatever `open` says, so refusing in `onClose` is not enough.
   */
  dismissible?: boolean;
  /** The drag handle (`handleComponent`, default true): a 40 × 5 pt `bg-foreground/22` bar. */
  handle?: boolean;
  /** The `surface0` panel with 12 pt top corners (`SheetBackground`, default true); false draws none (a clear sheet). */
  surface?: boolean;
  /**
   * While true, Escape and Android Back call `onBack` and the sheet stays (a sheet showing a pushed page: the
   * source's `onBack` returning true). A press on the backdrop or a drag still closes it.
   */
  backEnabled?: boolean;
  /** Escape or Back while `backEnabled`: step back a page. */
  onBack?: () => void;
  /**
   * Leave a raised software keyboard up as it opens (`keepsKeyboard`: the sheet's own field raises it). Any other
   * sheet dismisses it as it opens on iOS and Android, so a keyboard another input left up doesn't cover it.
   */
  keepsKeyboard?: boolean;
  /**
   * Under the content, at the bottom of what shows (NSH's footer slot, which keeps it there while a drag moves the
   * panel between detents). With snap points only; a content-sized sheet's footer is its content's last part.
   */
  footer?: JSX.Element;
  /** The safe area's bottom inset pads the frame, or the footer when there is one (default true); false when a scroller pads it. */
  padBottom?: boolean;
  /** What screen readers call the sheet, a dialog: its title. */
  accessibilityLabel?: string;
  /** On the view holding the content. */
  testID?: string;
  children?: JSX.Element;
}

const BACKDROP_CLASSES: Record<number, string> = {
  52: "bg-palette-black/52",
};

function backdropClass(opacity: number | undefined): string {
  if (opacity === undefined) return "bg-transparent";
  const percent = Math.round(opacity * 100);
  return BACKDROP_CLASSES[percent] ?? `bg-palette-black/${percent}`;
}

/** The app's sheet and menu backdrop as a class (`SHEET_BACKDROP_OPACITY`). */
export const SHEET_BACKDROP_CLASS = backdropClass(SHEET_BACKDROP_OPACITY);

/** The part of a snap-point sheet's frame hidden below its visible bottom at a smaller detent; a scroller pads its end by it. */
const SheetHiddenBottom = context<() => number>(() => 0);
const zeroHiddenBottom = () => 0;

/** A scroller's end padding inside a snap-point sheet (default 0 outside one), so its last content reaches the visible bottom. */
export function useSheetHiddenBottom(): () => number {
  return SheetHiddenBottom();
}

/**
 * A bottom sheet over a backdrop (`IsolatedBottomSheetModal` + `useIsolatedBottomSheetVisibility`): it slides in
 * while `open` and out when it goes false, rests at `snapPoints` (or fits its content), and closes on a backdrop
 * press, a drag down, Escape and Android Back, telling the owner through `onClose`.
 * With snap points NSH's panel is as tall as the largest detent and rests lower for a smaller one, so the content
 * frame fills the whole panel (`SheetVisibleFrame`): it follows a drag natively, with no JS height state to lag
 * behind the panel, and the part below the visible bottom at a smaller detent is hidden there. The footer goes to
 * NSH's footer slot, which stays at the bottom of what shows at every detent and while a drag moves the panel.
 * The look is the compact sheet's: `surface0`, 12 pt top corners, the 40 × 5 handle, the 0.52 black backdrop when
 * `backdropOpacity` asks for it.
 */
export function BottomSheet(props: BottomSheetProps) {
  // A sheet is modal: while open it owns every key, so no shell shortcut fires behind it.
  useOverlayKeys(() => props.open && props.overlayClaim !== false, () => props.overlayClaim || { modal: true });
  const snapIndex = signal(props.index ?? 0);
  const heights = computed(() => (props.snapPoints ?? []).map((point) => snapPointHeight(point, windowSize().height)));
  const detents = computed<SheetDetent[]>(() => heights().map((height) => ({ height })));
  const resting = () => Math.min(Math.max(0, snapIndex()), heights().length - 1);
  const fitsContent = () => heights().length === 0;
  // Below the visible bottom at a smaller detent (none while the keyboard lifts a snap-point sheet to its largest).
  const hiddenBottom = computed(() => {
    if (fitsContent() || keyboardFrame().height > safeArea().bottom) return 0;
    const list = heights();
    return Math.max(0, Math.max(0, ...list) - (list[resting()] ?? 0));
  });
  const footer = computed(() => props.footer);
  // A close the sheet reported (backdrop, swipe, Escape without `backEnabled`): Escape's `onCancel`, which
  // follows a backdrop press too, steps back only when no close came with it.
  let closing = false;

  effect(() => {
    if (!props.open) return;
    untracked(() => {
      closing = false;
      snapIndex.set(props.index ?? 0);
      // useIsolatedBottomSheetVisibility: a newly opened sheet owns input.
      if (isNative && !props.keepsKeyboard) Keyboard.dismiss();
    });
  });

  // The content-pan claim (contentPan === false): the wrapper answers every pan itself and
  // refuses termination, so the sheet's own pan never starts from the body. The grabber and any
  // header outside the wrapper still pan it.
  // A caller that passes `contentPan` can switch it while open (the side panel sheet frees it on a tab whose body
  // is one scroller): the claim exists then and answers only while `contentPan` is false.
  const contentClaim =
    props.contentPan !== undefined
      ? PanResponder.create({
          onStartShouldSetPanResponder: () => props.contentPan === false,
          onMoveShouldSetPanResponder: () => props.contentPan === false,
          onPanResponderGrant: () => {},
          onPanResponderMove: () => {},
          onPanResponderRelease: () => {},
          onPanResponderTerminationRequest: () => false,
        })
      : null;

  return (
    <BaseSheet
      open={props.open}
      side="bottom"
      detents={fitsContent() ? [] : detents()}
      detent={fitsContent() ? null : detents()[resting()]}
      onDetentChange={(e) => {
        const height = typeof e.detent === "object" && "height" in e.detent ? e.detent.height : null;
        const index = height === null ? -1 : heights().indexOf(height);
        if (index >= 0) snapIndex.set(index);
      }}
      closeOnSwipe={props.dismissible !== false && props.closeOnSwipe !== false}
      closeOnEscape={props.dismissible !== false && !props.backEnabled}
      closeOnBackdropPress={props.dismissible !== false && props.backdropOpacity !== undefined}
      grabber={props.handle !== false}
      grabberClass={SHEET_GRABBER_CLASS}
      grabberAccessibilityLabel="Bottom sheet handle"
      popupClass={props.surface === false ? "bg-transparent" : SHEET_SURFACE_CLASS}
      popupStyle={fitsContent() ? { maxHeight: props.maxHeight ?? windowSize().height * FIT_CONTENT_MAX_HEIGHT } : undefined}
      backdropClass={backdropClass(props.backdropOpacity)}
      accessibilityLabel={props.accessibilityLabel}
      onOpenChange={(e) => {
        if (e.open) return;
        closing = true;
        props.onClose();
      }}
      onCancel={() => {
        if (!props.backEnabled) return;
        // Escape and Back reach only `onCancel` while `closeOnEscape` is off; a backdrop press reports its
        // close too, in the same turn.
        setTimeout(() => {
          if (!closing && props.open) props.onBack?.();
        }, 0);
      }}
      onOpen={() => props.onOpen?.()}
      onClose={() => props.onDismiss?.()}
      footer={
        fitsContent() ? undefined : (
          <If when={footer()}>
            {(content) => (
              <View
                class={props.surface !== false ? "bg-surface0" : undefined}
                style={{ paddingBottom: props.padBottom !== false ? Math.max(0, safeArea().bottom - keyboardFrame().height) : 0 }}
              >
                {content()}
              </View>
            )}
          </If>
        )
      }
    >
      <If
        when={!fitsContent()}
        else={
          <SheetHiddenBottom.Provider value={zeroHiddenBottom}>
            <View testID={props.testID} class="min-h-0 shrink">
              {props.header}
              <View class="min-h-0 shrink" {...contentClaim?.panHandlers}>{props.children}</View>
            </View>
          </SheetHiddenBottom.Provider>
        }
      >
        <SheetHiddenBottom.Provider value={hiddenBottom}>
          <SheetVisibleFrame
            padBottom={props.padBottom !== false && !footer()}
            testID={props.testID}
            panHandlers={contentClaim?.panHandlers}
            header={props.header}
          >
            {props.children}
          </SheetVisibleFrame>
        </SheetHiddenBottom.Provider>
      </If>
    </BaseSheet>
  );
}

/** `SheetVisibleFrame`: the sheet's header and body filling NSH's panel, whose bottom edge is the visible sheet's bottom. */
function SheetVisibleFrame(props: {
  padBottom: boolean;
  testID?: string;
  /** The content-pan claim (see BottomSheetProps.contentPan); absent: no claim. */
  panHandlers?: PanResponderInstance["panHandlers"];
  header?: JSX.Element;
  children?: JSX.Element;
}) {
  const paddingBottom = () => (props.padBottom ? Math.max(0, safeArea().bottom - keyboardFrame().height) : 0);
  return (
    <View testID={props.testID} class="min-h-0 flex-1 overflow-hidden" style={{ paddingBottom: paddingBottom() }}>
      {props.header}
      <View class="min-h-0 flex-1" {...props.panHandlers}>{props.children}</View>
    </View>
  );
}

/**
 * A sheet's scroller: no indicator, taps reach the content's controls
 * while the keyboard is up (`keyboardShouldPersistTaps="handled"`), the safe area's bottom inset (plus
 * `extraBottom`) under the content, a drag at its top handing over to the sheet (NSH does it natively on iOS).
 * `fill`: it takes the frame's height (a snap-point sheet); otherwise it shrinks to its content (a
 * content-sized sheet).
 */
export function BottomSheetScroll(props: {
  fill?: boolean;
  /** Points under the content beyond the safe area's (the menu sheet's 4). */
  extraBottom?: number;
  /** The safe area's bottom inset pads the content (default true; false when the frame pads it). */
  padBottom?: boolean;
  class?: string;
  contentClass?: string;
  testID?: string;
  children?: JSX.Element;
}) {
  // NSH lifts a bottom sheet by the keyboard's height past the safe area (nsh-base popup.rs `keyboard_lift`), so a
  // content-sized sheet's own bottom inset stays under the keyboard, up or not: the inset pads its content always. A
  // snap-point sheet stands on the keyboard, so there it pads only what the keyboard leaves of the inset.
  const hiddenBottom = useSheetHiddenBottom();
  const inset = () => (props.fill ? Math.max(0, safeArea().bottom - keyboardFrame().height) : safeArea().bottom);
  // The panel is as tall as the largest detent even at rest at a smaller one: its part of the frame below the
  // visible bottom is padded after the content, so the last content still reaches the visible bottom.
  const paddingBottom = () => (props.padBottom === false ? 0 : inset()) + (props.extraBottom ?? 0) + hiddenBottom();
  return (
    <Scroll
      testID={props.testID}
      class={cx(props.fill ? "min-h-0 flex-1" : "min-h-0 shrink", props.class)}
      contentClass={props.contentClass}
      contentStyle={{ paddingBottom: paddingBottom() }}
      scrollbar={false}
      keyboardShouldPersistTaps="handled"
    >
      {props.children}
    </Scroll>
  );
}
