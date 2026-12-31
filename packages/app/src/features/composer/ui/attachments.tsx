// The attach menu (its + a round button in a border-accent ring, foreground-secondary glyph) and the attachment tray: the
// menu ("Add attachment", top-start, offset 8, min width 220), Add image, Upload file and the tray's labels, and the pills (48 tall, radius md, 1 px
// border-accent; the remove disc 24 at -8/-8, shown on hover). An image pill opens it in src/ui's
// Lightbox (one `{ type: "uri" }` source, no gallery).
import { Image, Keyboard, signal, View } from "nsh";
import { householdChrome, isCompact, isNative } from "../../../app";
import { cx, Icon, Lightbox, Menu, MenuItem, TooltipContent, UiText } from "../../../ui";
import type { ComposerFile } from "../logic/state";
import { composerToolbarGeometry, touchComposerControls, type ToolbarLabelSize } from "../logic/geometry";
import { ComposerMenuSheet } from "./composer-sheet";

export interface AttachmentMenuItem {
  id: string;
  label: string;
  icon: "image" | "clipboard-paste" | "paperclip";
  disabled?: boolean;
  onSelect: () => void;
}

export function AttachButton(props: { items: readonly AttachmentMenuItem[]; disabled: boolean; labelSize?: ToolbarLabelSize }) {
  const open = signal(false);
  // A household chat's is a plain paperclip, touch-sized everywhere.
  const household = () => !householdChrome().codingTools;
  const touch = () => household() || touchComposerControls();
  const geometry = () => composerToolbarGeometry(touch(), isCompact(), props.labelSize);
  const trigger = () => {
    // Attach's own slop: its smaller disc still reaches the 44 pt touch / 28 pt pointer floor.
    const slop = geometry().attachSlop;
    return (
    <View
      class={cx(
        "group shrink-0 items-center justify-center rounded-(--radius-control) border hover:bg-surface2 active:bg-surface2 aria-expanded:bg-surface2",
        household() ? "border-transparent" : "border-border-accent",
        props.disabled && "opacity-50",
      )}
      style={{ width: geometry().attachDisc, height: geometry().attachDisc, marginRight: geometry().attachGap }}
      role={isCompact() ? "button" : undefined}
      disabled={isCompact() ? props.disabled : undefined}
      hitSlop={slop > 0 ? { top: slop, bottom: slop, left: slop, right: slop } : undefined}
      accessibilityLabel="Add attachment"
      testID="message-input-attach-button"
      tooltip={isNative ? undefined : <TooltipContent label="Add attachment" placement="top" offset={8} />}
      onPress={isCompact() ? () => {
        if (isNative) Keyboard.dismiss();
        open.set(true);
      } : undefined}
    >
      <Icon name={household() ? "paperclip" : "plus"} size={household() ? 20 : geometry().attachGlyph} color="foreground-secondary" hoverColor="foreground" />
    </View>
    );
  };
  return (
    <If when={props.items.length}>
      <If when={isCompact()} else={
        <Menu placement="top" align="start" offset={8} minWidth={220} testID="message-input-attachment-menu" trigger={trigger()}>
          <Each of={props.items as AttachmentMenuItem[]} key={(item) => item.id}>
            {(item) => (
              <MenuItem
                label={item().label}
                icon={item().icon}
                disabled={item().disabled || props.disabled}
                testID={`message-input-attach-${item().id}`}
                onSelect={item().onSelect}
              />
            )}
          </Each>
        </Menu>
      }>
        {trigger()}
        <ComposerMenuSheet title="Add attachment" open={open()} onClose={() => open.set(false)} testID="message-input-attachment-menu">
          <Each of={props.items as AttachmentMenuItem[]} key={(item) => item.id}>
            {(item) => (
              <View
                class="mx-1 min-h-11 flex-row items-center gap-2 rounded-(--radius-small) px-2 py-2 active:bg-surface2 disabled:opacity-50"
                role="menuitem"
                disabled={item().disabled || props.disabled}
                testID={`message-input-attach-${item().id}`}
                onPress={() => { open.set(false); item().onSelect(); }}
              >
                <Icon name={item().icon} size={16} color="foreground-muted" />
                <UiText>{item().label}</UiText>
              </View>
            )}
          </Each>
        </ComposerMenuSheet>
      </If>
    </If>
  );
}

/** renderSendError: `note` (the mockup's error line) in palette red 500. */
export function SendError(props: { message: string | undefined }) {
  return (
    <If when={props.message}>
      {(message) => (
        <UiText size="note" color="palette-red-500" role="alert" testID="composer-send-error">
          {message()}
        </UiText>
      )}
    </If>
  );
}

export interface PendingAttachment {
  id: string;
  name: string;
}

export function AttachmentTray(props: { files: readonly ComposerFile[]; pending?: readonly PendingAttachment[]; disabled: boolean; onRemove: (id: string) => void }) {
  const preview = signal<string | null>(null);
  return (
    <>
      <If when={props.files.length || props.pending?.length}>
        <View class="flex-row flex-wrap gap-2" testID="composer-attachment-tray">
          <Each of={props.files as ComposerFile[]} key={(file) => file.id}>
            {(file) => (
              <AttachmentPill
                file={file()}
                disabled={props.disabled}
                onOpen={() => {
                  const uri = file().previewUri;
                  if (uri) preview.set(uri);
                }}
                onRemove={() => props.onRemove(file().id)}
              />
            )}
          </Each>
          <Each of={[...(props.pending ?? [])]} key={(file) => file.id}>
            {(file) => (
              <View class="overflow-hidden rounded-(--radius-small) border border-border-accent" testID="composer-pending-file-attachment">
                <FileAttachmentLabel name={file().name} pending />
              </View>
            )}
          </Each>
        </View>
      </If>
      <Lightbox source={preview() ? { type: "uri", uri: preview()! } : null} onClose={() => preview.set(null)} />
    </>
  );
}

/** The pill's subtitle: the extension upper-cased. */
function getFileTypeLabel(fileName: string): string | null {
  const dot = fileName.lastIndexOf(".");
  if (dot <= 0 || dot === fileName.length - 1) return null;
  return fileName.slice(dot + 1).toUpperCase();
}

// The remove disc is hidden at rest on the desktops (`md:`, not compact) and takes no press while hidden, as the
// reference's closeButtonHidden does (opacity 0, pointerEvents none). Every state class carries `md:` too: a
// breakpoint sorts after `hover:`, so an unprefixed `hover:opacity-100` would lose to `md:opacity-0`.
function AttachmentPill(props: { file: ComposerFile; disabled: boolean; onOpen: () => void; onRemove: () => void }) {
  const image = () => !!props.file.previewUri;
  return (
    <View class="group relative" testID={image() ? "composer-image-attachment-pill" : "composer-file-attachment-pill"}>
      <View
        class="overflow-hidden rounded-(--radius-small) border border-border-accent"
        role={image() ? "button" : undefined}
        disabled={image() ? props.disabled : undefined}
        accessibilityLabel={image() ? "Open image attachment" : props.file.name}
        testID={image() ? "composer-image-attachment-open" : undefined}
        onPress={image() ? props.onOpen : undefined}
      >
        <If
          when={props.file.previewUri}
          else={
            <FileAttachmentLabel name={props.file.name} subtitle={props.file.subtitle} directory={props.file.mimeType === "application/x-directory"} />
          }
        >
          {(uri) => <Image src={uri()} class="h-12 w-12" style={{ objectFit: "cover" }} />}
        </If>
      </View>
      <View
        role="button"
        class={cx("absolute -left-2 -top-2 z-10 size-6 items-center justify-center rounded-(--radius-control) border border-border bg-surface2",
          !isNative && "md:opacity-0 md:pointer-events-none md:group-hover:opacity-100 md:group-hover:pointer-events-auto md:hover:opacity-100 md:hover:pointer-events-auto md:focus-visible:opacity-100 md:focus-visible:pointer-events-auto")}
        disabled={props.disabled}
        hitSlop={8}
        accessibilityLabel={image() ? "Remove image attachment" : "Remove file attachment"}
        testID="composer-attachment-remove"
        onPress={props.onRemove}
      >
        <Icon name="x" size={12} color="foreground-muted" />
      </View>
    </View>
  );
}

function FileAttachmentLabel(props: { name: string; subtitle?: string; directory?: boolean; pending?: boolean }) {
  return (
    <View class="min-h-12 flex-row items-center gap-2 bg-surface1 px-3 py-1" style={{ maxWidth: 260 }}>
      <View class="items-center justify-center" style={{ width: 18 }}>
        <Icon name={props.directory ? "folder" : "file-text"} size={14} color="foreground-muted" />
      </View>
      <View class="min-w-0 shrink">
        <UiText size="note" numberOfLines={1}>{props.name}</UiText>
        <UiText size="xs" color="foreground-muted" numberOfLines={1}>
          {props.subtitle ?? getFileTypeLabel(props.name) ?? (props.pending ? "" : "File")}
        </UiText>
      </View>
    </View>
  );
}
