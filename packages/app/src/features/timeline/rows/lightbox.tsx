// The timeline's image lightbox: src/ui's `Lightbox` over the timeline view state. This file resolves the
// shown image's original (at hand, or a read of one the host stores, pending until it settles) and
// pages a gallery; the viewport stays the same across pages, so the toolbar under a resting pointer keeps
// paging. A tool image's gallery has "Save image" through the shell's `downloadFile`: on the Mac the
// original goes into ~/Downloads with a toast naming where; on iOS and Android, as "Share image", it is written under
// the app's data folder and handed to the system's share sheet (nsh-extra's `Share`; the sheet isn't anchored to the
// button: see README). The zoom (pinch, Control + wheel, a double press back to the fit) is src/ui's ZoomableImage, on NSH's Scroll zoom.
import { computed, signal, untracked } from "nsh";
import { canDownloadFiles, downloadFile } from "../../../app";
import { Lightbox, type LightboxSource, toast } from "../../../ui";
import type { LightboxImage, LightboxState } from "../view-state";

/**
 * `imageFileName`: the image's name (`tool-image-<n>` without one), its extension the one
 * its type says (`.jpg` stands for `image/jpeg`).
 */
export function imageFileName(image: LightboxImage, index: number): string {
  const name = image.name ?? `tool-image-${index + 1}`;
  if (!image.mime?.startsWith("image/")) return name;
  const dot = name.lastIndexOf(".");
  const extension = dot <= 0 || dot === name.length - 1 ? "" : name.slice(dot);
  const actual = `.${image.mime.slice(6)}`;
  const suffix = extension.toLowerCase();
  if (suffix === actual || (image.mime === "image/jpeg" && suffix === ".jpg")) return name;
  return `${name.slice(0, name.length - extension.length)}${actual}`;
}

/** A `data:` URI's bytes (its base64 payload). */
export function dataUriBytes(uri: string): Uint8Array {
  const binary = atob(uri.slice(uri.indexOf(",") + 1));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function TimelineLightbox(props: {
  state: LightboxState | null;
  onClose: () => void;
  onNavigate: (direction: -1 | 1) => void;
}) {
  const image = computed(() => (props.state ? (props.state.images[props.state.index] ?? null) : null));
  // A stored original is read when its page shows; a stale read is dropped. The resource keeps the last page's
  // original while the next one loads, so a load in flight reads as pending.
  const stored = computed(async () => {
    const original = image()?.original;
    if (typeof original !== "function") return undefined;
    return original().catch((): LightboxSource => ({ type: "failed" }));
  });
  const read = (): LightboxSource => (stored.loading() ? { type: "pending" } : (stored() ?? { type: "pending" }));
  const source = (): LightboxSource | null => {
    const shown = image();
    if (!shown) return null;
    return typeof shown.original === "function" ? read() : shown.original;
  };
  // `save`: one at a time (`saving` takes the button away until it settles).
  const sharing = signal(false);
  const share = async () => {
    const state = untracked(() => props.state);
    const shown = untracked(image);
    const original = untracked(source);
    if (!state || !shown || original?.type !== "uri" || untracked(sharing)) return;
    sharing.set(true);
    try {
      const bytes = dataUriBytes(original.uri);
      await downloadFile({ fileName: imageFileName(shown, state.index), read: async () => ({ bytes, size: bytes.byteLength }) });
    } catch {
      toast.error("Couldn't save image");
    } finally {
      sharing.set(false);
    }
  };
  // Not on the web, which has no file to write (`canDownloadFiles`).
  const canShare = () => canDownloadFiles() && source()?.type === "uri" && !sharing();
  return (
    <Lightbox
      source={source()}
      onClose={props.onClose}
      gallery={
        props.state?.gallery
          ? {
              index: props.state.index,
              count: props.state.images.length,
              onNavigate: props.onNavigate,
              onSave: canShare() ? () => void share() : undefined,
            }
          : undefined
      }
    />
  );
}
