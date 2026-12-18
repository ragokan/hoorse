import { computed } from "nsh";
import { isCompact } from "../../../app";
import type { IconName } from "../../../ui/icons/Icon";
import { openCodePermissionToolDetail, type ToolCallDetail, type ToolImage } from "../../../core/index";
import { resolveToolCallIconName, type ToolCallIcon } from "../logic/tool-call-icon-name";
import { countEditLines, type EditLineCounts } from "../logic/diff";
import { genuiBuild } from "../logic/genui-registry";
import { buildToolCallPresentation } from "../logic/tool-presentation";
import type { ToolCallStatus } from "../logic/stream-types";
import { createRevealedText } from "../text-reveal";
import { type TimelineEnvironment, useTimeline } from "../view-state";
import { ExpandableBadge, type ExpandableBadgeProps } from "./expandable-badge";
import { ToolCallDetailsContent } from "./tool-call-details";
import { liveShellOutputSource } from "../logic/live-shell-output";

/** The tool icons of `resolveToolCallIcon`, as `src/ui` icon names. */
export const TOOL_CALL_ICONS: Record<ToolCallIcon, IconName> = {
  wrench: "wrench",
  square_terminal: "square-terminal",
  eye: "eye",
  pencil: "pencil",
  search: "search",
  bot: "bot",
  sparkles: "sparkles",
  brain: "brain",
  hoorse: "hoorse-logo",
};

/** Details of a call inside an opened tool call group are at most this tall. */
export const GROUPED_TOOL_CALL_DETAIL_MAX_HEIGHT = 200;

export interface ToolCallProps {
  itemId: string;
  toolName: string;
  args?: unknown;
  /** The assistant message holding the tool part (GenUI ticks live on its metadata). */
  messageId?: string;
  error?: unknown;
  status: ToolCallStatus;
  detail?: ToolCallDetail;
  cwd?: string;
  metadata?: Record<string, unknown>;
  maxDetailHeight?: number;
  /** Shown as its own row rather than inside a tool call group. */
  standalone?: boolean;
  /** The result's images, for a GenUI row that draws them (Trustme's show_image). */
  images?: readonly ToolImage[];
}

/** What a tool call shows (`presentToolCall`), read by its row and by the compact sheet. */
export function createToolCallModel(props: ToolCallProps, env: TimelineEnvironment) {
  const effectiveDetail = (): ToolCallDetail | undefined => {
    if (props.detail) return props.detail;
    if (props.args !== undefined) return { type: "unknown", input: props.args, output: null };
    return undefined;
  };
  const running = () => props.status === "running";
  /**
   * A running edit waiting on approval has no result metadata, and its input need not carry the replaced
   * text: its proposed diff is the one the permission dock shows, from the request's own metadata.
   */
  const pendingPermissionDetail = (): ToolCallDetail | undefined => {
    const detail = effectiveDetail();
    if (!running() || detail?.type !== "edit" || detail.unifiedDiff || detail.oldString || detail.newString) return undefined;
    const itemId = props.itemId;
    const request = env.timeline.permissions().find((candidate) => {
      const source = candidate.source;
      return source?.type === "tool" && `${source.messageID}:tool:${source.id}` === itemId;
    });
    const pending = request ? openCodePermissionToolDetail(request) : undefined;
    return pending?.type === "edit" && pending.unifiedDiff ? pending : undefined;
  };
  // The row's diff, read by its presentation and its edit counts: a waiting edit's proposed diff, else its tool result's.
  const detail = computed((): ToolCallDetail | undefined => pendingPermissionDetail() ?? effectiveDetail());
  // A row reads its presentation many times (label, target, icon, details); build it once per change.
  const presentation = computed(() =>
    buildToolCallPresentation({
      toolName: props.toolName,
      status: props.status,
      error: props.error ?? null,
      detail: detail(),
      metadata: props.metadata,
      cwd: props.cwd ?? env.cwd(),
      resolveIcon: resolveToolCallIconName,
    }),
  );
  // An edit's +N -M, from the diff the row shows; failed and canceled edits show none.
  const diffCounts = (): EditLineCounts | undefined => {
    const current = detail();
    if (!current || props.status === "failed" || props.status === "canceled") return undefined;
    return countEditLines(current);
  };
  return {
    presentation,
    running,
    diffCounts,
    openFilePath: () => env.openFile,
    // `liveOutput`: a running command's details read its output so far.
    liveOutput: () =>
      liveShellOutputSource({ status: props.status, detail: presentation().detail, metadata: props.metadata }, env.timeline.sessionID),
  };
}

export function ToolCall(props: ToolCallProps) {
  const env = useTimeline();
  const genui = genuiBuild();
  if (genui?.isTool(props.toolName)) {
    // Trustme's GenUI cards replace the tool row (render_spec, show_widget, edit_widget);
    // read_me and every other tool keep the standard row. The renderer is loaded lazily.
    const args = props.args ?? (props.detail?.type === "unknown" ? props.detail.input : undefined);
    return (
      <genui.Slot
        toolName={props.toolName}
        args={args}
        status={props.status}
        itemId={props.itemId}
        messageId={props.messageId}
        error={props.error}
        images={props.images}
        metadata={props.metadata}
      />
    );
  }
  const call = createToolCallModel(props, env);
  const presentation = call.presentation;
  const running = call.running;
  const openFilePath = call.openFilePath;
  const liveOutput = call.liveOutput;
  // On compact a press opens the details in the tool call sheet; the row stays closed.
  const expanded = () => env.view.isCallExpanded(props.itemId);
  const toggle = () => {
    if (isCompact()) {
      // `openingSnap`: a running command opens at the tall snap, where its newest line shows.
      env.view.openToolCall(props.itemId, presentation().detail?.type === "shell" && running() ? 1 : 0);
      return;
    }
    env.view.setCallExpanded({ callId: props.itemId, expanded: !expanded(), standalone: props.standalone ?? true });
  };
  // The row's mark at its end: a ✓ for a command that exited 0, `exit N` for one that did not, a failed call's error line.
  const exitCode = () => {
    const detail = presentation().detail;
    return detail?.type === "shell" && typeof detail.exitCode === "number" ? detail.exitCode : undefined;
  };
  const exited = () => exitCode() !== undefined && exitCode() !== 0;
  // A computed: the row reads it more than once, and a plain function would hand it a new object each time.
  const result = computed((): ExpandableBadgeProps["result"] => {
    if (exited()) return { text: `exit ${exitCode()}`, exit: true };
    if (props.status === "failed") return { text: presentation().errorText?.trim().split("\n")[0] || "Failed" };
    if (props.status === "completed" && presentation().detail?.type === "shell" && props.metadata?.status !== "running") return "ok";
    return undefined;
  });
  const openTarget = () => {
    const target = presentation().peerTarget;
    const open = env.openSession;
    return target && open ? () => open(target) : undefined;
  };
  const openFile = () => {
    const path = presentation().openFilePath;
    const open = openFilePath();
    return path && open ? () => open(path) : undefined;
  };
  // Native reasoning parts count in groups but render no empty rows.
  const hidden = computed(() => props.toolName === "thinking" && (typeof props.args !== "string" || !props.args.trim()));
  return (
    <>
      {hidden() ? null : (
        <ExpandableBadge
          testID="tool-call-badge"
          tool
          label={presentation().displayName}
          secondaryLabel={presentation().summary}
          diffCounts={call.diffCounts()}
          icon={TOOL_CALL_ICONS[presentation().icon]}
          isExpanded={!isCompact() && expanded()}
          onToggle={presentation().canOpenDetails ? toggle : undefined}
          onOpenTarget={openTarget()}
          onOpenFile={openFile()}
          renderDetails={
            presentation().canOpenDetails && !isCompact()
              ? () => (
                  <ToolCallDetailsContent
                    toolName={presentation().toolName}
                    detail={presentation().detail}
                    errorText={presentation().errorText}
                    maxHeight={props.maxDetailHeight ?? 400}
                    showLoadingSkeleton={presentation().isLoadingDetails}
                    streaming={running()}
                    onOpenFilePath={openFilePath()}
                    liveOutput={liveOutput()}
                  />
                )
              : undefined
          }
          isLoading={running()}
          isError={props.status === "failed" || exited()}
          result={result()}
        />
      )}
    </>
  );
}

/** A reasoning part: a "thinking" tool row whose text is paced while it streams (`ThoughtSlot`). */
export function ThoughtRow(props: { itemId: string; text: string; status: "loading" | "ready"; standalone?: boolean; maxDetailHeight?: number }) {
  const revealed = createRevealedText({
    key: () => props.itemId,
    // A cell handed another item reads this row's props once more before the row goes, and the row's "hidden" check (a
    // computed) reads them when the reveal moves: what it reads then is not a thought's, and has no text.
    text: () => props.text ?? "",
    phase: () => (props.status === "ready" ? "complete" : "streaming"),
  });
  return (
    <ToolCall
      itemId={props.itemId}
      toolName="thinking"
      args={revealed()}
      status={props.status === "ready" ? "completed" : "running"}
      standalone={props.standalone}
      maxDetailHeight={props.maxDetailHeight}
    />
  );
}