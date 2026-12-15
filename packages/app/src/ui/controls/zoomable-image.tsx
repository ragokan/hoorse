// The zoomable image of the lightbox and the Files panel's image preview, on NSH's Scroll zoom. The content fits
// its viewport (`fit`: the lightbox's 16 pt around it, at most 960 × 640) and zooms from 1× to `maxScale` (8× by
// default): a trackpad pinch or Control + wheel on the desktops (the mouse wheel scrolls), a pinch on iOS and Android,
// where NSH's scroll view zooms around the top left corner. The toolbar (zoom in ×1.25, zoom out ×0.8, reset, then
// `actions`) sits at the top right, shown while the pointer is over it or the keyboard focus is in it, and always on
// iOS and Android. A press beside the content reports `onPressOutside`; a double press goes back to the fit.
import { cleanup, computed, createAnimatedValue, Easing, effect, Image, type ImageAsset, type JSX, PanResponder, Scroll, type ScrollRef, signal, View, type ViewStyle } from "nsh";
import { isNative } from "../../app/platform/form-factor";
import { safeInsets } from "../../app/platform/safe-area";
import type { IconName } from "../icons/Icon";
import { controlSizingForLayout, type ControlSizing, sizingClass } from "../mobile/sizing";
import { IconButton, resolveIconButtonGapHitSlop } from "./icon-button";
import { cx } from "./shared";
import { atFitZoom, atMaxZoom } from "./zoom-limits";

export interface ViewportSize {
  width: number;
  height: number;
}

/** A button after the zoom ones in the toolbar (a lightbox's close, previous / next). */
export interface ZoomableImageAction {
  icon: IconName;
  label: string;
  onPress: () => void;
  testID?: string;
}

export interface ZoomableImageProps {
  /** A URL (`file:`, `https:`, `data:`), an `asset:/` path or an imported asset. Without one, `children` show at `contentSize`. */
  uri?: string | ImageAsset;
  children?: JSX.Element;
  /** The content's own size (only its aspect matters); without one, an image's is read when it loads. */
  contentSize?: ViewportSize;
  /** The room around the fit, and its largest size (the lightbox's `LIGHTBOX_FIT`). */
  fit?: { padding?: number; maxWidth?: number; maxHeight?: number };
  /** Fit the content inside the window's safe-area insets as well as `fit`, centred in that safe box (the lightbox). */
  fitSafeArea?: boolean;
  /** The largest zoom; 1 for none, which also hides the zoom buttons. Default 8. */
  maxScale?: number;
  actions?: readonly ZoomableImageAction[];
  /** Names the content for screen readers (role `image`). */
  accessibilityLabel?: string;
  /** A press beside the content (a lightbox closing). */
  onPressOutside?: () => void;
  /** A new value starts again from the fit; the view stays mounted, so the toolbar under a resting pointer keeps showing. */
  resetKey?: string | number;
  /** A horizontal swipe at the fit moved to the next (1) or previous (-1) page (a gallery's swipe paging). */
  onSwipe?: (direction: -1 | 1) => void;
  /** Whether a page exists in `direction`; a swipe toward an edge does nothing. */
  canSwipe?: (direction: -1 | 1) => boolean;
  /** Keep the toolbar clear of the window's safe area (the full-screen lightbox's status bar, cutout and gesture bar). */
  safeAreaToolbar?: boolean;
  onError?: (message: string) => void;
  class?: string;
  testID?: string;
}

interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}
const NO_INSETS: Insets = { top: 0, right: 0, bottom: 0, left: 0 };

/** The fitted frame of `content` in `view`, in viewport points: inside `fit`'s padding and `maxWidth`/`maxHeight`,
 * and inside `insets` (centred in the safe area when there are any). */
function fittedImageFrame(
  view: ViewportSize,
  content: ViewportSize,
  fit: { padding?: number; maxWidth?: number; maxHeight?: number } | undefined,
  insets: Insets = NO_INSETS,
): { width: number; height: number; x: number; y: number } {
  const padding = fit?.padding ?? 0;
  const maxWidth = Math.max(0, Math.min(view.width - insets.left - insets.right - padding * 2, fit?.maxWidth ?? Number.POSITIVE_INFINITY));
  const maxHeight = Math.max(0, Math.min(view.height - insets.top - insets.bottom - padding * 2, fit?.maxHeight ?? Number.POSITIVE_INFINITY));
  const scale = Math.min(maxWidth / content.width, maxHeight / content.height);
  const width = content.width * scale;
  const height = content.height * scale;
  return {
    width,
    height,
    x: insets.left + (view.width - insets.left - insets.right - width) / 2,
    y: insets.top + (view.height - insets.top - insets.bottom - height) / 2,
  };
}

const DEFAULT_MAX_SCALE = 8;
const NO_INTRINSIC_SIZE: ViewportSize = { width: 300, height: 150 };
const ZOOM_IN = 1.25;
const ZOOM_OUT = 0.8;

/** The toolbar actions sit 8 pt apart on a pointer (4 on touch): 4 pt a side on the Mac reaches 28, none on touch. */
export function zoomToolbarHitSlop(sizing: ControlSizing) {
  return resolveIconButtonGapHitSlop(8, sizing);
}

const SWIPE_START = 8;
const SWIPE_DISTANCE = 0.25;
const SWIPE_VELOCITY = 500;
const RESET_SETTLE_MS = 360;
/** A still tap: how far it may wander, and how long it may rest, to count as a tap beside the image. */
const TAP_SLOP = 10;
const TAP_MAX_MS = 600;

/**
 * The direction a one-finger horizontal drag starts a gallery swipe in (1 next, -1 previous), or null.
 * Only at the fit: zoomed in, a horizontal drag pans the zoomed image and never pages; two fingers are a pinch.
 */
export function swipeDirectionAt(zoom: number, dx: number, dy: number, activeTouches: number): -1 | 1 | null {
  if (!atFitZoom(zoom) || activeTouches !== 1) return null;
  if (Math.abs(dx) <= Math.abs(dy) || Math.abs(dx) < SWIPE_START) return null;
  return dx < 0 ? 1 : -1;
}

/** An active swipe must cancel when a second finger lands (a pinch), the zoom leaves the fit, or a reset is pending. */
export function swipeCancelAt(zoom: number, activeTouches: number, resetting: boolean): boolean {
  return activeTouches > 1 || !atFitZoom(zoom) || resetting;
}

/**
 * Whether a released drag commits a page swipe: always horizontally dominant, and either past 25 % of the
 * viewport width or a fling in the drag's direction (500 pt/s). No cap: a big screen takes 25 % of its width too.
 */
export function swipeCommits(dx: number, dy: number, vx: number, width: number, allowed: boolean): boolean {
  if (!allowed || width <= 0) return false;
  if (Math.abs(dx) <= Math.abs(dy)) return false;
  if (Math.abs(dx) > width * SWIPE_DISTANCE) return true;
  return Math.abs(vx) > SWIPE_VELOCITY && Math.sign(vx) === Math.sign(dx);
}

/**
 * Whether a press in the viewport (`at`, in its points) lands on the image as it shows: the centred fit
 * (`zoom` 1) or the zoomed, scrolled frame. The zoomed frame's left/right margins scale with the zoom, so
 * its real left is `margin * zoom - offset.x` (the right band is still the image, not outside).
 */
export function onImageAt(
  view: ViewportSize,
  fit: ViewportSize,
  zoom: number,
  offset: { x: number; y: number },
  margin: number,
  at: { x: number; y: number },
  insets: Insets = NO_INSETS,
): boolean {
  const width = fit.width * zoom;
  const height = fit.height * zoom;
  const safeWidth = view.width - insets.left - insets.right;
  const safeHeight = view.height - insets.top - insets.bottom;
  const left = (margin > 0 ? margin * zoom : insets.left + Math.max(0, (safeWidth - width) / 2)) - offset.x;
  const top = insets.top + Math.max(0, (safeHeight - height) / 2) - offset.y;
  return at.x >= left && at.x <= left + width && at.y >= top && at.y <= top + height;
}

export function ZoomableImage(props: ZoomableImageProps) {
  const id = () => props.testID ?? "zoomable-image";
  const maxScale = () => props.maxScale ?? DEFAULT_MAX_SCALE;
  const insets = () => (props.fitSafeArea ? safeInsets() : NO_INSETS);
  const viewport = signal<ViewportSize | null>(null);
  const loaded = signal<{ uri: string | ImageAsset; size: ViewportSize } | null>(null);
  const zoom = signal(1);
  const hovered = signal(false);
  const focusWithin = signal(false);
  let scroller: ScrollRef | undefined;
  // Where the content sits in the viewport, from the last scroll event.
  let offset = { x: 0, y: 0 };

  const ready = () => props.uri === undefined || loaded()?.uri === props.uri;
  const contentSize = (): ViewportSize => {
    const known = loaded();
    return props.contentSize ?? (known && known.uri === props.uri ? known.size : NO_INTRINSIC_SIZE);
  };
  // The fit: inside the safe-area insets, the padding and the fit's largest size.
  const fitted = (): ViewportSize => {
    const view = viewport();
    if (!view) return { width: 0, height: 0 };
    const { width, height } = fittedImageFrame(view, contentSize(), props.fit, insets());
    return { width, height };
  };
  // The full-screen lightbox's Scroll keeps its vertical room inside the status/gesture insets; the side insets are
  // part of the fitted frame's horizontal margins.
  const verticalContentInset = computed(() => {
    if (!props.fitSafeArea) return undefined;
    const current = safeInsets();
    return current.top !== 0 || current.bottom !== 0 ? { top: current.top, bottom: current.bottom } : undefined;
  });

  // Gallery swipe and reset state. A motion generation invalidates stale animation completions; a reset token
  // invalidates a pending reset settle when a newer zoom, interaction or page change arrives.
  const swipeX = createAnimatedValue(0);
  const swipeOpacity = createAnimatedValue(1);
  let motion = 0;
  let swipeCancelled = false;
  let dragging = false;
  let tap: { id: number; x: number; y: number; time: number } | null = null;
  let fallbackPress = false;
  let resetToken = 0;
  let resetPending = false;
  let resetTimer: ReturnType<typeof setTimeout> | undefined;
  let ownPageChange = false;
  let ownPageTimer: ReturnType<typeof setTimeout> | undefined;
  const stopSwipe = () => {
    void swipeX.stop();
    void swipeOpacity.stop();
  };
  const settleSwipe = () => {
    swipeX.set(0);
    swipeOpacity.set(1);
  };
  const invalidateReset = () => {
    resetToken++;
    resetPending = false;
    clearTimeout(resetTimer);
    resetTimer = undefined;
  };
  const cancelSwipe = () => {
    motion++;
    swipeCancelled = true;
    stopSwipe();
    settleSwipe();
  };
  cleanup(() => {
    motion++;
    clearTimeout(resetTimer);
    clearTimeout(ownPageTimer);
    stopSwipe();
  });

  // A new fit, reset key or image starts from the fit again (NSH keeps the user's zoom otherwise).
  effect(() => {
    void fitted().width;
    void fitted().height;
    void props.resetKey;
    void props.uri;
    scroller?.zoomTo({ scale: 1, animated: false });
  });

  // A new page (an external change, a toolbar/tab switch or our own committed swipe): any pending slide-out is stale.
  effect(() => {
    void props.resetKey;
    void props.uri;
    invalidateReset();
    if (ownPageChange) {
      ownPageChange = false;
      clearTimeout(ownPageTimer);
      return;
    }
    motion++;
    // A late image load mid-drag must not clear the latch or snap the frame under the finger.
    if (dragging) return;
    swipeCancelled = false;
    stopSwipe();
    settleSwipe();
  });

  const reset = () => {
    clearTimeout(resetTimer);
    const token = ++resetToken;
    resetPending = true;
    scroller?.zoomTo({ scale: 1, animated: true });
    // The toolbar shows the fit at once; the token settles the pending state after the native animation.
    zoom.set(1);
    offset = { x: 0, y: 0 };
    resetTimer = setTimeout(() => {
      if (token !== resetToken) return;
      resetPending = false;
      resetTimer = undefined;
    }, RESET_SETTLE_MS);
  };
  const zoomBy = (factor: number) => {
    invalidateReset();
    if (zoom() * factor <= 1 + 0.001) return reset();
    scroller?.zoomTo({ scale: zoom() * factor, animated: true });
  };
  // Whether a point of the viewport is on the content as it shows: centred while smaller than the viewport, else
  // where the zoomed margins and offset have moved it.
  const onContent = (at: { x: number; y: number }) => {
    const view = viewport();
    if (!view) return true;
    return onImageAt(view, fitted(), zoom(), offset, centeredLeft(), at, insets());
  };

  // Gallery swipe at the fit: the image follows a single-finger horizontal drag and settles into the next page.
  const canSwipeToward = (direction: -1 | 1) => props.onSwipe !== undefined && (props.canSwipe?.(direction) ?? true);
  const snapBack = () => {
    const gen = motion;
    void Promise.all([
      swipeX.timing(0, { duration: 180, easing: Easing.out(Easing.ease) }),
      swipeOpacity.timing(1, { duration: 180, easing: Easing.out(Easing.ease) }),
    ]).then(([moved]) => {
      if (!moved.finished || gen !== motion) return;
      settleSwipe();
    });
  };
  const swipe = (direction: -1 | 1, dx: number, dy: number, vx: number) => {
    const width = Math.max(1, viewport()?.width ?? 320);
    if (!swipeCommits(dx, dy, vx, width, canSwipeToward(direction) && !resetPending && atFitZoom(zoom()))) {
      snapBack();
      return;
    }
    const gen = ++motion;
    void Promise.all([
      swipeX.timing(-direction * width, { duration: 150, easing: Easing.out(Easing.ease) }),
      swipeOpacity.timing(0, { duration: 150, easing: Easing.out(Easing.ease) }),
    ]).then(([moved]) => {
      if (!moved.finished || gen !== motion) return;
      // Our own page change must not cancel the slide-in; an external one while this is pending does.
      ownPageChange = true;
      props.onSwipe?.(direction);
      if (ownPageChange) {
        clearTimeout(ownPageTimer);
        ownPageTimer = setTimeout(() => {
          ownPageChange = false;
        }, 500);
      }
      const slideGen = ++motion;
      swipeX.set(direction * width);
      swipeOpacity.set(0);
      void Promise.all([
        swipeX.timing(0, { duration: 200, easing: Easing.out(Easing.ease) }),
        swipeOpacity.timing(1, { duration: 200, easing: Easing.out(Easing.ease) }),
      ]).then(([inFinished]) => {
        if (!inFinished || slideGen !== motion) return;
        settleSwipe();
      });
    });
  };
  const swipePan = PanResponder.create({
    onMoveShouldSetPanResponder: (_e, g) => {
      if (resetPending) return false;
      const direction = swipeDirectionAt(zoom(), g.dx, g.dy, g.numberActiveTouches);
      return props.onSwipe !== undefined && direction !== null && canSwipeToward(direction);
    },
    onPanResponderGrant: () => {
      motion++;
      dragging = true;
      swipeCancelled = false;
      stopSwipe();
      invalidateReset();
    },
    onPanResponderMove: (_e, g) => {
      if (swipeCancelled) return;
      if (swipeCancelAt(zoom(), g.numberActiveTouches, resetPending)) {
        cancelSwipe();
        return;
      }
      const width = Math.max(1, viewport()?.width ?? 320);
      const direction: -1 | 1 = g.dx < 0 ? 1 : -1;
      const dx = canSwipeToward(direction) ? g.dx : g.dx * 0.15;
      swipeX.set(dx);
      swipeOpacity.set(1 - 0.5 * Math.min(1, Math.abs(dx) / width));
    },
    onPanResponderRelease: (_e, g) => {
      dragging = false;
      if (swipeCancelled) {
        swipeCancelled = false;
        return;
      }
      if (swipeCancelAt(zoom(), g.numberActiveTouches, resetPending)) {
        cancelSwipe();
        swipeCancelled = false;
        return;
      }
      const direction: -1 | 1 = g.dx < 0 ? 1 : -1;
      swipe(direction, g.dx, g.dy, g.vx);
    },
    onPanResponderTerminate: () => {
      dragging = false;
      cancelSwipe();
      swipeCancelled = false;
    },
    onPanResponderTerminationRequest: () => true,
    onShouldBlockNativeResponder: () => false,
  });
  // The scroll content spans the viewport horizontally, so at the fit the zoomed frame is offset to the centre of the
  // safe area itself (the side insets are part of that frame). Its margins sum to the viewport width, keeping the
  // zoomed pan formula the same.
  const centeredLeft = () => {
    const view = viewport();
    if (!(maxScale() > 1 && view)) return 0;
    const { x } = fittedImageFrame(view, contentSize(), props.fit, insets());
    return Math.max(0, x);
  };
  const centeredRight = () => {
    const view = viewport();
    if (!(maxScale() > 1 && view)) return 0;
    return Math.max(0, view.width - fitted().width - centeredLeft());
  };
  const controlsVisible = () => isNative || hovered() || focusWithin();
  // The toolbar sits 8 in from the top-right; the full-screen lightbox adds the status bar, cutout and side insets.
  const toolbarStyle = (): ViewStyle => {
    const insets = props.safeAreaToolbar ? safeInsets() : undefined;
    return { top: 8 + (insets?.top ?? 0), right: 8 + (insets?.right ?? 0), pointerEvents: "box-none" };
  };
  const toolbar = (): (ZoomableImageAction & { disabled: boolean })[] => {
    const scale = zoom();
    const zoomActions = maxScale() > 1
      ? [
          { icon: "zoom-in" as const, label: "Zoom in", onPress: () => zoomBy(ZOOM_IN), disabled: atMaxZoom(scale, maxScale()), testID: `${id()}-zoom-in` },
          { icon: "zoom-out" as const, label: "Zoom out", onPress: () => zoomBy(ZOOM_OUT), disabled: atFitZoom(scale), testID: `${id()}-zoom-out` },
          { icon: "scan" as const, label: "Reset view", onPress: reset, disabled: atFitZoom(scale), testID: `${id()}-reset` },
        ]
      : [];
    return [...zoomActions, ...(props.actions ?? []).map((action) => ({ ...action, disabled: false }))];
  };

  // A notice (no zoom) is centered by its flex; zoomed content is centered by `centerContent`.
  return (
    <View
      class={cx("relative min-h-0 flex-1 overflow-hidden", props.class)}
      style={ready() ? undefined : { opacity: 0 }}
      testID={id()}
      onLayout={(e) => {
        const { width, height } = e.bounds.size;
        const current = viewport();
        if (width <= 0 || height <= 0 || (current && current.width === width && current.height === height)) return;
        viewport.set({ width, height });
      }}
      onMouseEnter={() => hovered.set(true)}
      onMouseMove={() => hovered.set(true)}
      onMouseLeave={() => hovered.set(false)}
      onFocusIn={() => focusWithin.set(true)}
      onFocusOut={() => focusWithin.set(false)}
      onTouchStartCapture={(e) => {
        if (e.touches.length > 1) invalidateReset();
      }}
      onWheel={() => invalidateReset()}
      {...swipePan.panHandlers}
    >
      <Scroll
        ref={(node) => {
          scroller = node;
        }}
        class="absolute inset-0"
        minimumZoomScale={1}
        maximumZoomScale={maxScale()}
        centerContent
        contentInset={verticalContentInset()}
        contentStyle={maxScale() > 1 ? undefined : { flexGrow: 1, alignItems: "center", justifyContent: "center" }}
        onScroll={(e) => {
          // A reset's own animation reports intermediate scales; the eager fit stands until the token settles.
          if (resetPending) return;
          zoom.set(e.zoomScale);
          offset = e.offset;
        }}
        onPress={(e) => {
          if (fallbackPress) return;
          if (e.clickCount >= 2) return reset();
          if (props.onPressOutside && !onContent(e.position)) props.onPressOutside();
        }}
        role={props.accessibilityLabel ? "image" : undefined}
        accessibilityLabel={props.accessibilityLabel}
        testID={`${id()}-canvas`}
        // NSH's Android Scroll never reports onPress for a tap on its own surface (the app's headless and Mac runs do):
        // a still single-finger tap is taken from the touch events here, so the same outside-press geometry still
        // closes the lightbox when the finger lands on the dark margin. Remove when NSH #6107 is fixed: these capture
        // handlers, `tap`, `fallbackPress` (and onPress's check of it), TAP_SLOP and TAP_MAX_MS.
        onTouchStartCapture={(e) => {
          if (!props.onPressOutside) return;
          if (e.touches.length > 1) {
            tap = null;
            return;
          }
          const touch = e.changedTouches[0];
          if (touch) tap = { id: touch.identifier, x: touch.pageX, y: touch.pageY, time: e.timestamp };
        }}
        onTouchMoveCapture={(e) => {
          if (!tap) return;
          if (e.touches.length !== 1) {
            tap = null;
            return;
          }
          const touch = e.touches.find((candidate) => candidate.identifier === tap?.id) ?? e.touches[0];
          if (!touch || Math.hypot(touch.pageX - tap.x, touch.pageY - tap.y) > TAP_SLOP) tap = null;
        }}
        onTouchEndCapture={(e) => {
          const start = tap;
          tap = null;
          if (!start || !props.onPressOutside) return;
          if (e.touches.some((candidate) => candidate.identifier !== start.id)) return;
          const touch = e.changedTouches.find((candidate) => candidate.identifier === start.id);
          if (!touch) return;
          if (Math.hypot(touch.pageX - start.x, touch.pageY - start.y) > TAP_SLOP) return;
          const elapsed = e.timestamp - start.time;
          if (!(elapsed >= 0 && elapsed <= TAP_MAX_MS)) return;
          // The full-window lightbox's canvas starts at the window's origin, so page points are its viewport points.
          if (!onContent({ x: touch.pageX, y: touch.pageY })) {
            fallbackPress = true;
            props.onPressOutside();
            setTimeout(() => (fallbackPress = false), 0);
          }
        }}
        onTouchCancelCapture={() => {
          tap = null;
        }}
      >
        <View class="shrink-0 items-center justify-center" style={{ width: fitted().width, height: fitted().height, marginLeft: centeredLeft(), marginRight: centeredRight() }}>
          {props.uri !== undefined ? (
            <Image
              src={props.uri}
              class="size-full object-contain"
              style={{ translate: [swipeX, 0], opacity: swipeOpacity }}
              fadeDuration={0}
              testID={`${id()}-image`}
              onLoad={(e) => {
                if (props.uri === undefined) return;
                loaded.set({
                  uri: props.uri,
                  size: e.size.width > 0 && e.size.height > 0 ? { width: e.size.width, height: e.size.height } : NO_INTRINSIC_SIZE,
                });
              }}
              onError={(e) => props.onError?.(e.message)}
            />
          ) : (
            <View class="size-full items-center justify-center" style={{ translate: [swipeX, 0], opacity: swipeOpacity }}>
              {props.children}
            </View>
          )}
        </View>
      </Scroll>
      <View class={cx("absolute z-10 flex-row", sizingClass("gap", { touch: 4, pointer: 8 }))} style={toolbarStyle()} testID={`${id()}-toolbar`}>
        <Each of={toolbar()} key={(action) => action.label}>
          {(action) => (
            <IconButton
              icon={action().icon}
              accessibilityLabel={action().label}
              size="small"
              disabled={action().disabled}
              hitSlop={zoomToolbarHitSlop(controlSizingForLayout(false))}
              class="bg-surface2"
              style={controlsVisible() ? undefined : { opacity: 0, pointerEvents: "none" }}
              testID={action().testID}
              onPress={action().onPress}
            />
          )}
        </Each>
      </View>
    </View>
  );
}
