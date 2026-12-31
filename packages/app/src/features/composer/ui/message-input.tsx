// The composer's input surface: the growing editor, the toolbar row, Send / Stop, the focus hint,
// Enter policy, recall and the surface's slots.
// NSH's Input reports keys without modifiers, so Mod+Enter, the completion keys
// and the recall arrows are keymap bindings made while the editor has the focus.
import { computed, effect, inputModality, type InputRef, type JSX, keymap, type PasteEvent, type PointerType, signal, Text, untracked, View, windowSize } from "nsh";
import { Haptics } from "nsh/mobile";
import { appActive, appActivelyVisible, blockMobilePanelOpen, focusScopeHold, focusedAppWindow, isAndroid, isCompact, isDesktop, isMacOS, isNative, useBack, usePaneFocus } from "../../../app";
import { householdChrome } from "../../../app/layout/household-chrome";
import { PROMPT_FILES_MAX_BYTES } from "../../../core";
import { BareInput, cx, composerTextWeightClass, DiscButton, editingTextEntry, fontSizes, Icon, type IconName, Kbd, lineHeight, lineHeightOf, proseSpellCheck, SHADOW_CLASS, SHADOW_ELEVATION, textSize, UiText } from "../../../ui";
import { namesPastedFiles } from "../attachments";
import type { CompletionsState } from "../completions";
import type { ComposerDraft } from "../draft";
import { COMPOSER_HEADER_ROW, composerToolbarGeometry, resolveMaxInputHeight, toolbarOverhang, touchComposerControls, type ToolbarLabelSize } from "../logic/geometry";
import { resolveSendTooltipLabel, resolveSubmitAccessibilityHint, resolveSubmitAccessibilityLabel } from "../logic/labels";
import { ComposerRecall } from "../logic/recall";
import {
  computeSendButtonState,
  hasSendableComposerContent,
  resolveAlternateSendAction,
  resolveMessageInputEnterAction,
  resolvePrimaryActionKind,
  resolveSendCopy,
  runAlternateSendAction,
  runDefaultSendAction,
  shouldSteerNextQueued,
} from "../logic/state";
import { AttachButton, type AttachmentMenuItem, AttachmentTray, type PendingAttachment, SendError } from "./attachments";
import { CompletionsPopover } from "./completions";

/** From the composer's outer edge to its text: the padding and the 1 pt border. */
export const composerTextInset = () => composerToolbarGeometry(touchComposerControls(), isCompact()).horizontal + 1;

/** Space kept between the end of the placeholder and the focus hint. */
const FOCUS_HINT_GAP = 8;

export interface MessageInputHandle {
  focus(): void;
  blur(): void;
  /** Writes text as the draft's own replacement and puts the caret at `caret` (default: the end). */
  replace(text: string, caret?: number): void;
}

export interface MessageInputProps {
  draft: ComposerDraft;
  completions: CompletionsState;
  placeholder: string;
  connected: () => boolean;
  isRunning: () => boolean;
  /** Sends the draft: "send" (steers a running turn), "queue" (after it). */
  onSend: (action: "send" | "queue", dismissKeyboard: boolean) => void;
  /** Whether a queued send exists here (a session; a new session has none). */
  canQueue: boolean;
  onInterrupt?: () => void;
  /** Stop refuses presses (ComposerCancelButton `!writable`); without it, while the host is disconnected. */
  interruptDisabled?: () => boolean;
  interruptPending?: () => boolean;
  /** Pressing Send while it loads runs this instead (`onSubmitLoadingPress`: the session's interrupt while it can stop). */
  onSubmitLoadingPress?: () => void;
  /** Alt/Option+Enter while a turn runs: the draft goes ahead of the queued prompts (Queue first). */
  onQueueFirst?: () => void;
  /** Mod+Enter on an empty composer promotes the next queued prompt. */
  steerNextQueued?: () => void;
  canSteerNextQueued?: () => boolean;
  /** Sent messages, newest first, for Up / Down recall. */
  recallMessages?: () => readonly string[];
  attachmentMenu: readonly AttachmentMenuItem[];
  pendingAttachments?: readonly PendingAttachment[];
  attachmentBusy?: boolean;
  onPaste?: (event: PasteEvent, source: "native" | "desktop") => void;
  /** Rows over the text, a hairline under each (New session's title, then Host, Project and MCP); fullscreen leaves them out. */
  header?: readonly (() => JSX.Element)[];
  /** The empty editor's height in lines, where there is room for it (default: 1.5 on phones, 2 elsewhere). */
  minLines?: number;
  /** The toolbar's left content (the agent controls). */
  controls?: JSX.Element;
  /** The toolbar's picker label step: the in-session picker (default) or the New session screen's content-size labels
   * (which also scale the Attach disc on pointer layouts; touch keeps its picker metrics). */
  labelSize?: ToolbarLabelSize;
  /** The toolbar's right content before Send / Stop (the context window meter's slot). */
  rightContent?: JSX.Element;
  /** The send / attachment error above the editor. */
  error?: () => string | undefined;
  /** The owner puts the same editor in the fullscreen composer dock. */
  fullscreen?: () => boolean;
  setFullscreen?: (fullscreen: boolean) => void;
  fullscreenError?: JSX.Element;
  inlineCapacity?: number;
  /** Why Send is unavailable (replaces its tooltip). */
  submitDisabledReason?: () => string | undefined;
  /** Replaces "Send" for the new session screen's Create (submitButtonAccessibilityLabel). */
  submitLabel?: string;
  submitTestID?: string;
  /** The send disc's glyph (default arrow-up; Create uses the return glyph). */
  submitIcon?: IconName;
  /** Send shows (and works) with an empty draft (Create without a first prompt). */
  allowEmptySubmit?: boolean;
  /** Overrides whether Send is disabled (default: the draft cannot send or retry). */
  isSubmitDisabled?: () => boolean;
  /** Overrides whether a send is in flight (default: the draft is sending). */
  isSubmitLoading?: () => boolean;
  autoFocus?: boolean;
  handle?: (handle: MessageInputHandle) => void;
  onTextChange?: () => void;
  onFocusChange?: (focused: boolean) => void;
  caret: { get: () => number; set: (caret: number) => void };
  focused: { get: () => boolean; set: (focused: boolean) => void };
}

const KEY_OPTIONS = { when: "always", overFocused: true } as const;

export function MessageInput(props: MessageInputProps) {
  const draft = props.draft;
  const completions = props.completions;
  const recall = new ComposerRecall();
  const selection = signal({ start: 0, end: 0 });
  const pane = usePaneFocus();
  const fullscreen = () => props.fullscreen?.() ?? false;
  const closeFullscreen = () => props.setFullscreen?.(false);
  const composing = signal(false);
  const typingScope = focusScopeHold("message-input");
  const heldSend = signal(false);
  let exitAfterRelease = false;
  const sendContact = (down: boolean) => {
    heldSend.set(down);
    if (!down && exitAfterRelease) {
      exitAfterRelease = false;
      if (untracked(fullscreen)) closeFullscreen();
    }
  };
  // A household chat's composer is one row: attach, the text, Send or Stop. The build's own: it never changes on screen.
  const household = !untracked(householdChrome).codingTools;
  const oneRow = () => household && !fullscreen();
  let inputRef: InputRef | undefined;
  /** A household chat's few controls are touch-sized with a pointer too. */
  const touchSized = () => household || touchComposerControls();
  const geometry = () => composerToolbarGeometry(touchSized(), isCompact(), props.labelSize);

  const text = () => draft.text();
  const sending = () => (props.isSubmitLoading ? props.isSubmitLoading() : draft.submission().kind === "sending");
  const disabled = () => !props.connected() || !!props.attachmentBusy;
  const hasContent = () => hasSendableComposerContent({ hasText: /\S/.test(text()), attachments: draft.files(), hasExternalContent: false });
  const onQueue = () => (props.canQueue ? () => props.onSend("queue", false) : undefined);
  const primary = () =>
    fullscreen() || heldSend() ? "send" : resolvePrimaryActionKind({
      hasSendableContent: hasContent(),
      // A household chat always has its button: Send waits, off, for something to send.
      allowEmptySubmit: !!props.allowEmptySubmit || (household && !props.isRunning()),
      isAgentRunning: props.isRunning(),
      isSubmitLoading: sending(),
    });
  const sendState = () =>
    computeSendButtonState({
      disabled: disabled(),
      isSubmitDisabled: props.isSubmitDisabled?.() ?? !(draft.canSend() || draft.canRetry()),
      isSubmitLoading: sending(),
      hasLoadingPress: !!props.onSubmitLoadingPress,
    });
  const sendCopy = () =>
    resolveSendCopy({
      isSendButtonDisabled: sendState().isSendButtonDisabled,
      submitDisabledReason: props.submitDisabledReason?.(),
      hint: resolveSubmitAccessibilityHint({ canPressLoadingButton: sendState().canPressLoadingButton, alternateSendAction: alternateSend() }),
      tooltipLabel: resolveSendTooltipLabel({ submitButtonAccessibilityLabel: props.submitLabel }),
    });

  const sendContext = (dismissKeyboard: boolean) => ({
    isAgentRunning: untracked(props.isRunning),
    onQueue: untracked(onQueue),
    handleSendMessage: () => props.onSend("send", dismissKeyboard),
    handleQueueMessage: () => props.onSend("queue", dismissKeyboard),
  });
  const alternateSend = () => resolveAlternateSendAction({
    isAgentRunning: props.isRunning(),
    onQueue: onQueue(),
  });
  const sendDisabled = () => sendState().isSendButtonDisabled || (fullscreen() && !props.allowEmptySubmit && !hasContent());
  function send(alternate = false, dismissKeyboard = false) {
    // A loading Send takes no keys; pressing it can interrupt (pressSend).
    if (untracked(sendDisabled) || untracked(sendState).canPressLoadingButton) return;
    // New session keeps its Create error beside the full editor if the session wasn't created.
    if (untracked(fullscreen) && !props.allowEmptySubmit) {
      if (untracked(heldSend)) exitAfterRelease = true;
      else closeFullscreen();
    }
    if (alternate) runAlternateSendAction(sendContext(dismissKeyboard));
    else runDefaultSendAction(sendContext(dismissKeyboard));
  }
  const sendDefault = () => send();
  let buttonPointer: PointerType | null = null;
  function sendFromButton(alternate = false) {
    // A touch tap leaves the software keyboard down. Keep editing focus for hardware keys,
    // a mouse or a trackpad, including on a device with a touch screen.
    const dismissKeyboard = untracked(inputModality) !== "keyboard" &&
      (buttonPointer === null ? isNative : buttonPointer === "touch");
    buttonPointer = null;
    send(alternate, dismissKeyboard);
  }
  // SendButtonTooltip: while it loads and can be pressed, interrupting is its only action.
  const pressSend = () => {
    if (untracked(sendState).canPressLoadingButton) props.onSubmitLoadingPress?.();
    else sendFromButton();
  };
  const sendLabel = () => resolveSubmitAccessibilityLabel({
    submitButtonAccessibilityLabel: props.submitLabel,
    canPressLoadingButton: sendState().canPressLoadingButton,
    isAgentRunning: props.isRunning(),
  });
  const takeBack = useBack();
  effect(() => {
    if (!fullscreen() || !pane.focused()) return;
    const unblockDrawer = blockMobilePanelOpen();
    const off = isAndroid ? takeBack(closeFullscreen) : undefined;
    return () => { unblockDrawer(); off?.(); };
  });
  effect(() => {
    if (!appActivelyVisible() && untracked(heldSend)) sendContact(false);
  });

  function replace(next: string, caret = next.length) {
    draft.replaceText(next);
    selection.set({ start: caret, end: caret });
    props.caret.set(caret);
    // The new value reaches the editor with this turn's render; place the caret after it.
    queueMicrotask(() => inputRef?.setSelection(caret));
  }

  const handle: MessageInputHandle = {
    focus: () => inputRef?.focus(),
    blur: () => inputRef?.blur(),
    replace,
  };
  props.handle?.(handle);

  // A draft replacement the user did not type (a send cleared it, a failed send restored it):
  // the caret goes to the end.
  effect(() => {
    draft.replacement();
    const length = untracked(text).length;
    if (untracked(selection).end > length) {
      selection.set({ start: length, end: length });
      props.caret.set(length);
    }
  });

  function onEnter() {
    const action = resolveMessageInputEnterAction({
      submitOnEnter: isDesktop && !untracked(isCompact),
      shiftKey: false,
      metaKey: false,
      ctrlKey: false,
      isAgentRunning: untracked(props.isRunning),
      onQueue: untracked(onQueue),
    });
    if (action === "default-send" && !untracked(composing)) sendDefault();
  }

  function onAltEnter() {
    const queueFirst = props.onQueueFirst;
    const action = resolveMessageInputEnterAction({
      submitOnEnter: isDesktop && !untracked(isCompact),
      shiftKey: false,
      metaKey: false,
      ctrlKey: false,
      altKey: true,
      onQueueFirst: queueFirst
        ? () => {
            queueFirst();
            return true;
          }
        : undefined,
      isAgentRunning: untracked(props.isRunning),
      onQueue: untracked(onQueue),
    });
    if (action === "queue-first") queueFirst?.();
    else if (action === "default-send") sendDefault();
  }

  function onModEnter() {
    if (
      props.steerNextQueued &&
      shouldSteerNextQueued({
        metaKey: true,
        shiftKey: false,
        altKey: false,
        isAgentRunning: untracked(props.isRunning),
        isSubmitLoading: untracked(sending),
        disabled: untracked(disabled),
        text: untracked(text),
        canSteerNextQueued: props.canSteerNextQueued?.() ?? false,
      })
    ) {
      props.steerNextQueued();
      return;
    }
    const action = resolveMessageInputEnterAction({
      submitOnEnter: isDesktop && !untracked(isCompact),
      shiftKey: false,
      metaKey: true,
      ctrlKey: false,
      isAgentRunning: untracked(props.isRunning),
      onQueue: untracked(onQueue),
    });
    if (action === "alternate-send") send(true);
    else if (action === "default-send") sendDefault();
  }

  function recallKey(key: "ArrowUp" | "ArrowDown") {
    const next = recall.handleKeyPress(
      { key, hasModifier: false, input: { text: untracked(text), selection: untracked(selection) } },
      () => props.recallMessages?.() ?? [],
    );
    if (next !== null) replace(next, key === "ArrowUp" ? 0 : next.length);
  }
  const snapshot = () => ({ text: text(), selection: selection() });
  const recallUp = computed(() => !!props.recallMessages && recall.wouldHandle("ArrowUp", snapshot()));
  const recallDown = computed(() => !!props.recallMessages && recall.wouldHandle("ArrowDown", snapshot()));

  // The keys the editor cannot tell apart (no modifiers on onKeyPress) or must not take while a
  // list is open, bound only while it has the focus.
  effect(() => {
    if (!isDesktop || !pane.focused() || composing()) return;
    if (!props.focused.get() && !fullscreen()) return;
    const offs: (() => void)[] = [];
    if (!isCompact()) offs.push(keymap.bind("mod+enter", onModEnter, KEY_OPTIONS), keymap.bind("alt+enter", onAltEnter, KEY_OPTIONS));
    if (completions.open()) {
      offs.push(keymap.bind({ up: () => completions.move(-1), down: () => completions.move(1) }, { ...KEY_OPTIONS, repeat: true }));
      offs.push(keymap.bind("escape", () => completions.escape(), KEY_OPTIONS));
      if (completions.options().length) {
        offs.push(keymap.bind({ enter: () => completions.accept(), tab: () => completions.accept() }, KEY_OPTIONS));
      }
    } else {
      if (fullscreen()) offs.push(keymap.bind("escape", closeFullscreen, KEY_OPTIONS));
      if (recallUp()) offs.push(keymap.bind("up", () => recallKey("ArrowUp"), KEY_OPTIONS));
      if (recallDown()) offs.push(keymap.bind("down", () => recallKey("ArrowDown"), KEY_OPTIONS));
    }
    return () => offs.forEach((off) => off());
  });

  const contentHeight = signal(0);
  const placeholderHeight = signal(0);
  const renderedLines = signal(0);
  const lineHeightInPoints = signal(0);
  // One and a half content lines on phones (the compact layout), two on the Mac and iPad, in the content type
  // scale's line height so it follows Settings › Appearance. The placeholder stays on the first line; the toolbar is unchanged.
  const linesHeight = (lines: number) => lines * lineHeightOf(fontSizes().content, "content");
  const crampedHeight = () => linesHeight(household ? 1 : isCompact() ? 1.5 : 2);
  const minHeight = () => (props.minLines ? linesHeight(props.minLines) : crampedHeight());
  /** Under the text: the toolbar's row. */
  const belowEditor = () => (household ? 0 : geometry().row + geometry().inputGap);
  const headerHeight = () => (props.header?.length ?? 0) * COMPOSER_HEADER_ROW[touchComposerControls() ? "touch" : "pointer"];
  const attachmentHeight = signal(0);
  // The placeholder's height the editor must hold. Its box is laid out exact (NSH rounds a text's edges to device
  // pixels and no longer its height up: two 19.2 pt lines are a 38 pt box at scale 1, and the point-ceil of that is 38,
  // short of the text), so a box of whole lines is read back as those lines at the first line's own, exact height.
  const placeholderContentHeight = () => {
    const height = placeholderHeight();
    const line = lineHeightInPoints();
    return line > 0 ? Math.max(height, Math.round(height / line) * line) : height;
  };
  const hasAttachments = () => draft.files().length || props.pendingAttachments?.length || props.error?.();
  const inlineHeight = () => Math.min(
    Math.max(minHeight(), Math.ceil(contentHeight()), isNative && !text() ? Math.ceil(placeholderContentHeight()) : 0),
    resolveMaxInputHeight(windowSize().height, isCompact()),
    // What the surface leaves the editor: the header, the toolbar's row, the padding, the 1 pt border above and below, the tray and its 12.
    Math.max(crampedHeight(), (props.inlineCapacity ?? Infinity) - headerHeight() - belowEditor() - (household ? geometry().bottom : geometry().top) - geometry().bottom - 2
      - (hasAttachments() ? attachmentHeight() + 12 : 0)),
  );
  const canExpand = () => {
    if (!isCompact() || fullscreen() || !props.setFullscreen || sending() || !text()) return false;
    // Some NSH renderers report the hidden paragraph as one Text line. Input reports its own
    // wrapped content height without the visible cap. The midpoint allows for rounding and
    // typeface padding between two and three lines.
    return renderedLines() > 2 || (lineHeightInPoints() > 0 && contentHeight() >= 2.5 * lineHeightInPoints());
  };
  // The browser blurs the focused textarea while its window isn't key and focuses it again on return:
  // the border and the hint show the input at rest meanwhile.
  const shownFocused = () => props.focused.get() && (isNative || (appActive() && focusedAppWindow() !== null));
  // The focus hint shows when the composer is active (the pane takes the keys), the app is not fullscreen, runs on
  // the web or desktop with the coding chrome (a Trustme chat, often a phone's browser, shows no keyboard hints), the
  // input is unfocused and the text is empty; whether it fits beside the placeholder decides the rest, at any width.
  const showFocusHint = () => isDesktop && householdChrome().codingTools && pane.interactive() && !fullscreen() && !shownFocused() && !text();
  // The hint sits over the editor's top right, so it shows only while the
  // placeholder, on one line, ends 8 before it. The placeholder's width comes from a hidden copy laid out with the
  // editor's fonts, the hint's from the hint itself (laid out invisible while it does not fit); a narrow window or a
  // chat beside the side panel hides the hint.
  const editorWidth = signal(0);
  const placeholderLine = signal<{ lines: number; width: number } | null>(null);
  const hintWidth = signal<number | null>(null);
  const focusHintFits = () => {
    const line = placeholderLine();
    const hint = hintWidth();
    if (!line || hint === null) return false;
    return line.lines === 1 && line.width + FOCUS_HINT_GAP + hint <= editorWidth();
  };

  return (
    <View class={cx("relative w-full", fullscreen() ? "min-h-0 flex-1 bg-surface1 p-4" : "shrink")} testID="message-input-root">
      <If when={fullscreen()}>
        <View class="mb-3 shrink-0 flex-row justify-end" testID="composer-fullscreen">
          <FullscreenButton exiting onPress={closeFullscreen} />
        </View>
      </If>
      <CompletionsPopover completions={completions} />
      <View
        class={cx(
          "w-full bg-surface1",
          fullscreen() ? "min-h-0 flex-1 gap-3" : cx(
            // The mockup's `.box` / `.pbox` ring, focused or not. Raised over the transcript on wide windows; phones draw it
            // flat, with its hairline alone.
            "shrink rounded-(--radius-control) border border-border-accent-over-page ios:overflow-hidden",
            !isCompact() && SHADOW_CLASS.lg,
            oneRow() && "flex-row flex-wrap items-end gap-x-1",
          ),
        )}
        style={fullscreen() ? undefined : {
          paddingTop: household ? geometry().bottom : geometry().top,
          paddingBottom: geometry().bottom,
          paddingHorizontal: geometry().horizontal,
        }}
        android={fullscreen() || isCompact() ? undefined : { elevation: SHADOW_ELEVATION.lg }}
        testID="message-input-surface"
      >
        <If when={!fullscreen() && !!props.header}>
          <View
            class="shrink-0"
            // Out to the surface's edges.
            style={{ marginTop: -geometry().top, marginHorizontal: -geometry().horizontal, marginBottom: geometry().top, height: headerHeight() }}
            testID="message-input-header"
          >
            {props.header!.map((row) => (
              // Its outer controls' 8 pt padding ends on the text rail.
              <View class="flex-1 flex-row items-center border-b border-border" style={{ paddingHorizontal: geometry().horizontal - 8 }}>
                {row()}
              </View>
            ))}
          </View>
        </If>
        <If when={!fullscreen() && hasAttachments()}>
          <View class={cx("mb-3 min-h-0 shrink gap-2", oneRow() && "w-full")} onLayout={(e) => attachmentHeight.set(e.bounds.size.height)}>
            <SendError message={props.error?.()} />
            <AttachmentTray files={draft.files()} pending={props.pendingAttachments} disabled={sending() || !!props.attachmentBusy} onRemove={(id) => draft.removeFile(id)} />
          </View>
        </If>
        <If when={oneRow()}>
          <View class="justify-center" style={{ height: geometry().row }}>
            <AttachButton items={props.attachmentMenu} disabled={disabled() || sending()} />
          </View>
        </If>
        <View
          class={fullscreen() ? "relative min-h-0 flex-1" : cx("relative shrink", household && "min-w-0 flex-1")}
          // One row: a single line stands in the middle of the buttons' height.
          style={fullscreen() ? undefined : household ? { marginVertical: Math.max(0, (geometry().row - linesHeight(1)) / 2) } : { marginBottom: geometry().inputGap }}
          onLayout={(e) => editorWidth.set(e.bounds.size.width)}
        >
          <If when={showFocusHint()}>
            <View class="absolute left-0 right-0 top-0" style={{ pointerEvents: "none" }} accessibilityElementsHidden>
              <Text
                class={cx(textSize.content, lineHeight.content, "invisible self-start", composerTextWeightClass())}
                onTextLayout={(e) => placeholderLine.set({ lines: e.lines.length, width: e.lines[0]?.bounds.size.width ?? 0 })}
              >
                {props.placeholder}
              </Text>
            </View>
          </If>
          <If when={!fullscreen() && ((isCompact() && !!props.setFullscreen) || (isNative && !text()))}>
            <View class="pointer-events-none absolute inset-x-0 top-0 max-md:pr-9" accessibilityElementsHidden>
              <Text
                class={cx("invisible", composerTextWeightClass(), textSize.content, !isNative && lineHeight.content)}
                onTextLayout={(e) => {
                  if (untracked(text)) renderedLines.set(e.lines.length);
                  else renderedLines.set(0);
                  const first = e.lines[0];
                  if (first) lineHeightInPoints.set(first.bounds.size.height);
                }}
                onLayout={(e) => {
                  if (!untracked(text)) placeholderHeight.set(e.bounds.size.height);
                }}
              >
                {(text() || props.placeholder) + "\u200b"}
              </Text>
            </View>
          </If>
          <BareInput
            {...editingTextEntry(isNative)}
            spellCheck={proseSpellCheck(isNative)}
            ref={(node) => (inputRef = node)}
            value={text()}
            onChange={(e) => {
              draft.setText(e.value);
              props.onTextChange?.();
            }}
            onSelectionChange={(e) => {
              selection.set(e);
              props.caret.set(e.end);
            }}
            multiline
            onSubmit={onEnter}
            onCompositionChange={(e) => composing.set(e.composing)}
            onContentSizeChange={(e) => contentHeight.set(e.size.height)}
            // The Mac's own paste also types the names of the files it pastes, so its text goes in here.
            pasteBehavior={isMacOS ? "report" : "insert"}
            onPaste={(e) => {
              if (isMacOS && e.text && !namesPastedFiles(e.text, e.uris)) inputRef?.insertText(e.text);
              props.onPaste?.(e, isNative ? "native" : "desktop");
            }}
            pasteMaxSize={isNative ? PROMPT_FILES_MAX_BYTES : undefined}
            onFocus={() => {
              props.focused.set(true);
              typingScope.focus();
              props.onFocusChange?.(true);
            }}
            onBlur={() => {
              composing.set(false);
              props.focused.set(false);
              typingScope.blur();
              props.onFocusChange?.(false);
            }}
            submitBehavior={isDesktop && !isCompact() ? "submit" : "newline"}
            placeholder={props.placeholder}
            autoFocus={isDesktop && !isCompact() && props.autoFocus}
            readonly={sending()}
            accessibilityLabel="Message input"
            testID="message-input"
            size="content"
            class={cx("w-full shrink", composerTextWeightClass(), !isNative && lineHeight.content, !fullscreen() && "max-md:pr-9", fullscreen() && "flex-1")}
            style={fullscreen() ? { minHeight: 0, textAlignVertical: "top" } : { height: inlineHeight(), textAlignVertical: isNative ? "top" : undefined }}
          />
          <If when={canExpand()}>
            <View class="absolute -right-3 top-0">
              <FullscreenButton onPress={() => props.setFullscreen?.(true)} />
            </View>
          </If>
          <If when={showFocusHint()}>
            <View
              class={cx("absolute right-0 top-0 flex-row items-center gap-1", !focusHintFits() && "invisible")}
              style={{ pointerEvents: "none" }}
              accessibilityElementsHidden={!focusHintFits()}
              testID={focusHintFits() ? "message-input-focus-hint" : undefined}
              onLayout={(e) => hintWidth.set(e.bounds.size.width)}
            >
              <Kbd chord={[["mod"], ["e"]]} />
              <UiText size="xs" color="foreground-muted">to focus</UiText>
            </View>
          </If>
        </View>
        <If when={fullscreen()}>{props.fullscreenError}</If>
        <View
          class={cx("shrink-0 flex-row items-center", fullscreen() ? "justify-end" : "justify-between")}
          style={{
            minHeight: fullscreen() ? geometry().disc : geometry().row,
            marginLeft: fullscreen() || household ? 0 : -toolbarOverhang(props.attachmentMenu.length ? "attach" : props.controls ? "label" : "none", touchComposerControls(), isCompact()),
            marginRight: fullscreen() ? 0 : -toolbarOverhang(primary() === "none" ? (props.rightContent ? "ring" : "none") : "disc", touchComposerControls(), isCompact()),
          }}
          testID="message-input-toolbar"
        >
          <If when={!fullscreen() && !household}>
            <View class="min-w-0 shrink grow flex-row items-center">
              <AttachButton items={props.attachmentMenu} disabled={disabled() || sending()} labelSize={props.labelSize} />
              {props.controls}
            </View>
          </If>
          <View
            class="shrink-0 flex-row items-center"
            style={{ gap: geometry().gap }}
            onTouchStartCapture={(event) => { buttonPointer = event.pointerType; }}
            onTouchCancel={() => { buttonPointer = null; }}
          >
            <If when={!fullscreen()}>{props.rightContent}</If>
            <If when={primary() === "send"}>
              <DiscButton
                sizing={touchSized() ? "touch" : "pointer"}
                class={touchSized() ? "ml-3" : "ml-1"}
                icon={props.submitIcon ?? "arrow-up"}
                loading={sending()}
                disabled={sendDisabled()}
                held={heldSend()}
                accessibilityLabel={sendLabel()}
                accessibilityHint={touchComposerControls() ? sendCopy().hint : undefined}
                testID={props.submitTestID ?? "message-input-send-button"}
                tooltip={sendCopy().tooltipLabel}
                shortcut={sendCopy().sendKeys ?? undefined}
                onPress={pressSend}
                onLongPress={() => {
                  if (isNative && untracked(alternateSend)) Haptics.impact("medium");
                  sendFromButton(true);
                }}
                onContact={sendContact}
              />
            </If>
            <If when={primary() === "active"}>
              <StopButton
                touchSized={touchSized()}
                disabled={(props.interruptDisabled?.() ?? !props.connected()) || !props.onInterrupt}
                pending={props.interruptPending?.() ?? false}
                onPress={() => props.onInterrupt?.()}
              />
            </If>
          </View>
        </View>
      </View>
    </View>
  );
}

/** ComposerCancelButton: the theme's red, a 30 pt rounded square (a 32 pt disc touch-sized) with a dark square; "Interrupt" ⎋ ⎋. */
function StopButton(props: { touchSized: boolean; disabled: boolean; pending: boolean; onPress: () => void }) {
  return (
    <DiscButton
      sizing={props.touchSized ? "touch" : "pointer"}
      tone="stop"
      class={props.touchSized ? "ml-3" : "ml-1"}
      loading={props.pending}
      disabled={props.disabled || props.pending}
      accessibilityLabel={(props.pending ? "Canceling " : "Stop ") + (householdChrome().codingTools ? "agent" : "helper")}
      testID="message-input-stop-button"
      tooltip="Interrupt"
      chord={[["escape"], ["escape"]]}
      onPress={props.onPress}
    />
  );
}

function FullscreenButton(props: { exiting?: boolean; onPress: () => void }) {
  const geometry = () => composerToolbarGeometry(touchComposerControls(), isCompact());
  return (
    <View
      role="button"
      class="shrink-0 items-center justify-center rounded-(--radius-control) active:bg-surface2"
      style={{ width: geometry().row, height: geometry().row, marginRight: props.exiting ? (geometry().row - geometry().iconGlyph) / -2 : 0 }}
      accessibilityLabel={props.exiting ? "Exit fullscreen" : "Fullscreen"}
      focusable={false}
      testID={props.exiting ? "composer-fullscreen-exit" : "composer-fullscreen-enter"}
      hitSlop={8}
      onPress={props.onPress}
    >
      <Icon name={props.exiting ? "minimize-2" : "maximize-2"} size={geometry().iconGlyph} color="foreground-muted" />
    </View>
  );
}
