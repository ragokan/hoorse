// The image lightbox: the image zoomable (ZoomableImage, on NSH's Scroll zoom) over a 90 % black backdrop on the
// Mac, solid black at touch sizing (phones and iPad, where the chat showed through the 90 % scrim), the
// toolbar's previous / next / save / close, "i / n" under it, the notices for an original that is too large or failed.
// Escape closes; the arrow keys and the toolbar's previous / next page a gallery.
//
// A gallery keeps one zoomable across its pages (its `resetKey` starts each page from the fit), so the toolbar under a
// resting pointer stays shown.
import { computed, effect, keymap, Overlay, signal, Text, View } from "nsh";
import { useOverlayKeys } from "../../app/input/overlay-keys";
import { isNative } from "../../app/platform/form-factor";
import { safeInsets } from "../../app/platform/safe-area";
import { controlSizing } from "../mobile/sizing";
import { textSize, UiText } from "../text";
import { cx } from "./shared";
import { Spinner } from "./spinner";
import { ToastHost } from "./toast";
import { type ViewportSize, ZoomableImage, type ZoomableImageAction } from "./zoomable-image";

/** What the lightbox shows: an image, or why there is none yet (`pending`) or at all. */
export type LightboxSource =
  | { type: "uri"; uri: string; contentSize?: ViewportSize }
  | { type: "pending" | "failed" | "too-large" };

/** A lightbox paging through several images (a message's or a tool call's). */
export interface LightboxGallery {
  /** The shown image, from 0. */
  index: number;
  count: number;
  /** Previous / next: the toolbar's chevrons and the arrow keys (called at either end too; clamp it). */
  onNavigate: (direction: -1 | 1) => void;
  /** Adds the toolbar's "Save image" ("Share image" on iOS and Android; download glyph) while an image shows. */
  onSave?: () => void;
}

export interface LightboxProps {
  /** Open while set. */
  source: LightboxSource | null;
  /** Escape, the backdrop, a press beside the image or the toolbar's close. */
  onClose: () => void;
  gallery?: LightboxGallery;
  /**
   * Default `attachment-lightbox`: the viewport; `-backdrop`, `-close`, `-page` ("i / n"),
   * `-notice`, `-image`, `-overlay`.
   */
  testID?: string;
}

/** `LIGHTBOX_FIT`: `SPACING[4]` around, at most 960 × 640. */
export const LIGHTBOX_FIT = { padding: 16, maxWidth: 960, maxHeight: 640 };
/** The box a gallery's notice or spinner page takes. */
export const LIGHTBOX_NOTICE_SIZE: ViewportSize = { width: 320, height: 96 };

/** The toolbar's buttons after the zoom ones (`lightboxActions`): previous, next, save, close, with test ids under `id`. */
export function lightboxActions(onClose: () => void, gallery: LightboxGallery | undefined, id: string): ZoomableImageAction[] {
  const actions: ZoomableImageAction[] = [];
  if (gallery && gallery.index > 0) actions.push({ icon: "chevron-left", label: "Previous image", onPress: () => gallery.onNavigate(-1), testID: `${id}-previous` });
  if (gallery && gallery.index + 1 < gallery.count) actions.push({ icon: "chevron-right", label: "Next image", onPress: () => gallery.onNavigate(1), testID: `${id}-next` });
  if (gallery?.onSave) actions.push({ icon: "download", label: isNative ? "Share image" : "Save image", onPress: gallery.onSave, testID: `${id}-save` });
  actions.push({ icon: "x", label: "Close image", onPress: onClose, testID: `${id}-close` });
  return actions;
}

/**
 * The image lightbox (`AttachmentLightbox`) over the window while `source` is set. The image fits in 16 pt of
 * room, at most 960 × 640, zooms from 1× to 8× and hides until it has loaded; a single image's notice or spinner
 * shows bare, a gallery's in the viewport, so its toolbar keeps paging.
 */
export function Lightbox(props: LightboxProps) {
  const open = computed(() => props.source !== null);
  // The lightbox is modal: while open it owns every key (its own arrow paging still works, as
  // the overlay's owner); no shell shortcut fires behind it.
  useOverlayKeys(open, { modal: true });
  return (
    <If when={open()}>
      <LightboxLayer lightbox={props} />
    </If>
  );
}

function LightboxLayer(p: { lightbox: LightboxProps }) {
  const props = p.lightbox;
  const id = () => props.testID ?? "attachment-lightbox";
  const source = (): LightboxSource => props.source ?? { type: "pending" };
  const sourceUri = () => {
    const value = source();
    return value.type === "uri" ? value.uri : null;
  };
  // The failure belongs to the image that failed: a new one starts without it from its first frame.
  const shownImage = () => `${props.gallery?.index ?? ""}\u0000${sourceUri() ?? ""}`;
  const failedImage = signal<string | null>(null);
  const errored = () => failedImage() === shownImage();
  const hasGallery = computed(() => props.gallery !== undefined);
  effect(() => {
    if (!hasGallery()) return;
    return keymap.bind(
      { left: () => props.gallery?.onNavigate(-1), right: () => props.gallery?.onNavigate(1) },
      { when: "always", overFocused: true },
    );
  });
  const notice = () => {
    const value = source();
    if (value.type === "too-large") return "Image is too large to open";
    if (value.type === "failed" || errored()) return "Couldn't load image";
    return null;
  };
  const uri = () => (notice() ? null : sourceUri());
  const contentSize = (): ViewportSize | undefined => {
    if (!uri()) return LIGHTBOX_NOTICE_SIZE;
    const value = source();
    return value.type === "uri" ? value.contentSize : undefined;
  };
  const actions = () => {
    const gallery = props.gallery;
    return lightboxActions(props.onClose, gallery && !uri() ? { ...gallery, onSave: undefined } : gallery, id());
  };
  const statusView = () => (
    <If when={notice()} else={<Spinner size="small" color="foreground-muted" />}>
      <UiText size="base" color="foreground-muted" testID={`${id()}-notice`}>
        {notice() ?? ""}
      </UiText>
    </If>
  );
  return (
    <Overlay style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }} onCancel={props.onClose} testID={`${id()}-overlay`}>
      <View
        class={controlSizing() === "touch" ? "absolute inset-0 bg-palette-black" : "absolute inset-0 bg-palette-black/90"}
        role="button"
        accessibilityLabel="Dismiss image"
        testID={`${id()}-backdrop`}
        onPress={props.onClose}
      />
      <View class="absolute inset-0 items-center justify-center" style={{ pointerEvents: "box-none" }}>
        <If when={props.gallery}>
          <Text
            class={cx("absolute text-palette-white", textSize.base)}
            style={{ bottom: safeInsets().bottom + 16, zIndex: 1 }}
            testID={`${id()}-page`}
          >
            {`${(props.gallery?.index ?? 0) + 1} / ${props.gallery?.count ?? 0}`}
          </Text>
        </If>
        <If when={hasGallery() || uri() !== null} else={statusView()}>
          <ZoomableImage
            uri={uri() ?? undefined}
            contentSize={contentSize()}
            maxScale={uri() ? undefined : 1}
            actions={actions()}
            accessibilityLabel={uri() ? "Open image attachment" : undefined}
            fit={LIGHTBOX_FIT}
            fitSafeArea
            resetKey={props.gallery?.index ?? 0}
            onSwipe={props.gallery ? (direction) => props.gallery?.onNavigate(direction) : undefined}
            canSwipe={
              props.gallery
                ? (direction) => {
                    const gallery = props.gallery;
                    if (!gallery) return false;
                    const next = gallery.index + direction;
                    return next >= 0 && next < gallery.count;
                  }
                : undefined
            }
            onPressOutside={props.onClose}
            safeAreaToolbar
            onError={() => failedImage.set(shownImage())}
            class="w-full flex-1 self-center"
            testID={id()}
          >
            {uri() ? null : <View class="flex-1 items-center justify-center">{statusView()}</View>}
          </ZoomableImage>
        </If>
      </View>
      {/* The backdrop covers the shell's toasts; at the bottom they clear the toolbar and "i / n". */}
      <ToastHost bottomOffset={safeInsets().bottom + 48} />
    </Overlay>
  );
}
