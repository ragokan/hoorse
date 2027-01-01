// The subagents pill: the status segments, "Archive finished subagents" with its progress or retry count, a row per
// child with its provider mark under the status overlay, the title base over the facts sm muted, the
// archive action revealed on hover. The children are the direct children of the session in the tree, each with its
// status and that of the subagents below it.
// TODO: virtualize more than 20 rows (a fixed-width panel without its own scroll, a FlatList up to 400 tall, its
// keyboard); this panel scrolls them all (README).
import { computed, type JSX, View } from "nsh";
import type { HostStore, SessionInfo } from "../../../core";
import { modelKey, sameElements, sessionActivity } from "../../../core";
import { Icon, IconButton, iconButtonGlyphSize, Spinner, STATUS_GEOMETRY, StatusRing, TOOLTIP_DELAY, UiText } from "../../../ui";
import { isCompact, isNative } from "../../../app";
import { modelProviderBrand } from "../logic/agent-controls";
import { type ArchiveFinishedStatus, isArchivingSubagent } from "../archive";
import { ComposerTrackActions, ComposerTrackPill, ComposerTrackRow, type ComposerTrackPillSegment, type TrackBucket } from "./bar";

/** The facts under a subagent's title, split so only the model ID truncates (`agent · providerID/` stays whole). */
export interface SubagentFacts {
  /** "agent · providerID/modelID · variant". */
  text: string;
  /** "agent · providerID/" (or the whole text when there is no model ID): the part the row never truncates. */
  prefix: string;
  /** The model ID: the only part the row truncates, at its end. */
  modelID: string;
  /** " · variant". */
  suffix: string;
}

/** A subagent's facts line with its model qualified by the actual provider ID (providerID/modelID). */
export function subagentFacts(
  agent: string | undefined,
  model: { providerID?: string; id?: string; variant?: string } | undefined,
): SubagentFacts | null {
  const modelLabel = model?.id ? (model.providerID ? modelKey({ providerID: model.providerID, id: model.id }) : model.id) : undefined;
  const text = [agent, modelLabel, model?.variant].filter(Boolean).join(" · ");
  if (!text) return null;
  if (!model?.id) return { text, prefix: text, modelID: "", suffix: "" };
  // NBSP at the piece boundaries so a flex row keeps the separator's spaces (as the usage reset line does).
  const gap = "\u00a0·\u00a0";
  const prefix = model.providerID ? `${agent ? `${agent} · ` : ""}${model.providerID}/` : agent ? `${agent}${gap}` : "";
  const suffix = [model.variant].filter(Boolean).map((part) => `${gap}${part}`).join("");
  return { text, prefix, modelID: model.id, suffix };
}

export interface SubagentRow {
  id: string;
  title: string;
  facts: string | null;
  factsParts: SubagentFacts | null;
  providerID?: string;
  status: TrackBucket;
  unavailable?: boolean;
}

type ChildrenOf = ReadonlyMap<string, readonly SessionInfo[]>;

/**
 * A child's status with what runs below it: it needs you when it or a descendant does, and works while any
 * of them does (which keeps it out of "Archive finished").
 */
function treeStatus(host: HostStore, session: SessionInfo, childrenOf: ChildrenOf, launched: boolean): TrackBucket {
  const own = childStatus(host, session, launched);
  const children = childrenOf.get(session.id);
  if (!children) return own;
  const launchedBelow = host.launchedSubagents(session.id);
  const below = children.map((child) => treeStatus(host, child, childrenOf, launchedBelow.has(child.id)));
  if (own === "needs_input" || below.includes("needs_input")) return "needs_input";
  return below.includes("running") ? "running" : own;
}

/** A child is also working while its parent's subagent job runs. */
function childStatus(host: HostStore, session: SessionInfo, launched: boolean): TrackBucket {
  const sources = host.statusSources(session.id);
  const bucket = sessionActivity({
    session,
    nested: true,
    status: sources.status,
    permissions: sources.permissions,
    forms: sources.forms,
    questionAudience: sources.questionAudience,
    usageLimit: sources.usageLimit,
  });
  if (bucket === "needs_input") return bucket;
  if (launched || sources.jobs) return "running";
  // A failed outcome reads "failed" unconditionally; sessionActivity's
  // unread gate (a nested child is never unread) would otherwise drop a plain failure to done.
  return bucket ?? (session.outcome === "failed" ? "failed" : "done");
}

/** Whether a session or one above it is archived; a parent that leads back to it ends the way up. */
function archivedFrom(host: HostStore, session: SessionInfo): boolean {
  const seen = new Set<string>();
  for (let at: SessionInfo | undefined = session; at && !seen.has(at.id); at = at.parentID ? host.session(at.parentID) : undefined) {
    if (at.time.archived) return true;
    seen.add(at.id);
  }
  return false;
}

/**
 * A session's direct children (a Side chat lists its own too), oldest first. The host's catalog changes with every
 * session's events: only the records below this session are read then, and the rows stay the same array until one of
 * them, or a status, changes.
 */
export function createSubagentRows(hostOf: () => HostStore | undefined, sessionId: string): () => readonly SubagentRow[] {
  const below = computed(
    (): readonly SessionInfo[] => {
      const host = hostOf();
      const session = host?.session(sessionId);
      return host && session && !archivedFrom(host, session) ? host.descendants([session]).slice(1) : [];
    },
    { equals: sameElements },
  );
  const childrenOf = computed((): ChildrenOf => {
    const children = new Map<string, SessionInfo[]>();
    for (const session of below()) {
      const siblings = children.get(session.parentID!);
      if (siblings) siblings.push(session);
      else children.set(session.parentID!, [session]);
    }
    children.get(sessionId)?.sort((left, right) => left.time.created - right.time.created);
    return children;
  });
  const children = () => childrenOf().get(sessionId) ?? [];
  const statuses = computed(
    (): readonly TrackBucket[] => {
      const host = hostOf();
      if (!host || !children().length) return [];
      const launched = host.launchedSubagents(sessionId);
      return children().map((child) => treeStatus(host, child, childrenOf(), launched.has(child.id)));
    },
    { equals: sameElements },
  );
  return computed(() => {
    const unavailable = !hostOf()?.connected();
    return children().map((session, index) => {
      const model = session.model as { id?: string; providerID?: string; variant?: string } | undefined;
      const facts = subagentFacts(session.agent, model);
      return {
        id: session.id,
        title: session.title ?? "",
        status: statuses()[index]!,
        unavailable,
        facts: facts?.text ?? null,
        factsParts: facts,
        providerID: model?.providerID,
      };
    });
  });
}

type ActiveBucket = Exclude<TrackBucket, "done">;
const ACTIVE_ORDER: ActiveBucket[] = ["needs_input", "failed", "usage_limited", "running", "attention"];

function rowLabel(row: SubagentRow): string {
  return row.unavailable ? `${row.title || "Subagent"} (Offline)` : row.title;
}
function rowBucket(row: SubagentRow): TrackBucket | null {
  return row.unavailable ? null : row.status;
}

function statusLabel(bucket: ActiveBucket, count: number): string {
  switch (bucket) {
    case "running":
      return `${count} working`;
    case "failed":
      return `${count} failed`;
    case "usage_limited":
      return `${count} usage limited`;
    case "needs_input":
      return count === 1 ? "1 needs you" : `${count} need you`;
    case "attention":
      return `${count} ready to review`;
  }
}

/** buildSubagentPillPresentation: a mark and a count per state present, else "N subagents". */
export function subagentPill(rows: readonly SubagentRow[]): { segments: ComposerTrackPillSegment[]; accessibilityLabel: string } {
  const buckets = rows.filter((row) => !row.unavailable).map(rowBucket);
  const counts = ACTIVE_ORDER.flatMap((bucket) => {
    const count = buckets.filter((candidate) => candidate === bucket).length;
    return count > 0 ? [{ bucket, count }] : [];
  });
  const offline = rows.filter((row) => row.unavailable).length;
  if (!counts.length && !offline) {
    const label = rows.length === 1 ? "1 subagent" : `${rows.length} subagents`;
    return { segments: [{ bucket: null, text: label }], accessibilityLabel: label };
  }
  const labels = counts.map(({ bucket, count }) => statusLabel(bucket, count));
  if (offline) labels.push(`${offline} offline`);
  return {
    segments: [
      ...counts.map(({ bucket }, index) => ({ bucket, text: labels[index] ?? "" })),
      ...(offline ? [{ bucket: null, text: `${offline} offline` }] : []),
    ],
    accessibilityLabel: labels.join(", "),
  };
}

export function finishedSubagents(rows: readonly SubagentRow[]): SubagentRow[] {
  return rows.filter((row) => !row.unavailable && row.status !== "running" && row.status !== "needs_input");
}

export function SubagentsTrack(props: {
  rows: readonly SubagentRow[];
  onOpenSubagent: (id: string) => void;
  onArchiveSubagent: (id: string) => void;
  onArchiveFinished?: () => void;
  archiveFinishedStatus: ArchiveFinishedStatus;
}) {
  const status = () => props.archiveFinishedStatus;
  const visible = () => props.rows.length > 0 || status().kind !== "idle";
  const pill = () => subagentPill(props.rows);
  const showArchiveFinished = () => finishedSubagents(props.rows).length > 0 || status().kind !== "idle";
  return (
    <If when={visible()}>
      <ComposerTrackPill testID="subagents-track-header" panelTitle="Subagents" segments={pill().segments} accessibilityLabel={pill().accessibilityLabel}>
        <If when={showArchiveFinished() && props.onArchiveFinished}>
          <ComposerTrackActions divided={props.rows.length > 0}>
            <ComposerTrackRow
              accessibilityLabel="Archive finished subagents"
              testID="subagents-track-archive-finished"
              disabled={status().kind === "archiving"}
              closeOnSelect={false}
              onPress={() => props.onArchiveFinished?.()}
            >
              {(active) => (
                <>
                  <Icon name="archive" size={14} color={active() ? "foreground" : "foreground-muted"} />
                  <UiText size="base" numberOfLines={1} class="min-w-0 shrink grow basis-auto">
                    Archive finished subagents
                  </UiText>
                  <If when={status().kind === "archiving" ? (status() as { completedCount: number; totalCount: number }) : null}>
                    {(progress) => (
                      <UiText size="sm" color="foreground-muted" class="min-w-0" style={{ flexShrink: 2 }} testID="subagents-track-archive-progress">
                        {`${progress().completedCount}/${progress().totalCount}`}
                      </UiText>
                    )}
                  </If>
                  <If when={status().kind === "failed" ? (status() as { failedCount: number; totalCount: number }) : null}>
                    {(failed) => (
                      <UiText size="sm" color="foreground-muted" class="min-w-0" style={{ flexShrink: 2 }} testID="subagents-track-archive-failed">
                        {`Retry (${failed().failedCount}/${failed().totalCount})`}
                      </UiText>
                    )}
                  </If>
                </>
              )}
            </ComposerTrackRow>
          </ComposerTrackActions>
        </If>
        <Each of={props.rows} key={(row) => row.id}>
          {(row) => <SubagentsTrackRow row={row()} onOpen={() => props.onOpenSubagent(row().id)} onArchive={() => props.onArchiveSubagent(row().id)} />}
        </Each>
      </ComposerTrackPill>
    </If>
  );
}

function SubagentsTrackRow(props: { row: SubagentRow; onOpen: () => void; onArchive: () => void }) {
  const label = () => (props.row.title || props.row.unavailable ? rowLabel(props.row) : "Loading...");
  const archiving = () => isArchivingSubagent(props.row.id);
  const showAction = (hovered: boolean) => isNative || hovered || archiving();
  return (
    <ComposerTrackRow accessibilityLabel={label()} testID={`subagents-track-row-${props.row.id}`} onPress={props.onOpen}>
      {(active) => (
        <>
          <StatusIcon bucket={rowBucket(props.row)} backdrop={active() ? "surface2" : "surface1"}>
            <Icon
              name={modelProviderBrand(props.row.providerID)}
              size={14}
              color="foreground-muted"
              testID={`subagents-track-row-icon-${modelProviderBrand(props.row.providerID)}`}
            />
          </StatusIcon>
          <View class="min-w-0 shrink grow basis-auto">
            <UiText size="base" numberOfLines={1}>
              {label()}
            </UiText>
            <If when={props.row.factsParts}>
              {(parts) => (
                <View class="min-w-0 flex-row items-center" testID={`subagents-track-row-facts-${props.row.id}`}>
                  <If when={parts().prefix}>
                    <UiText size="sm" color="foreground-muted" numberOfLines={1} class="shrink-0" testID={`subagents-track-row-facts-${props.row.id}-prefix`}>
                      {parts().prefix}
                    </UiText>
                  </If>
                  <If when={parts().modelID}>
                    <UiText size="sm" color="foreground-muted" numberOfLines={1} class="min-w-0 shrink" testID={`subagents-track-row-facts-${props.row.id}-model`}>
                      {parts().modelID}
                    </UiText>
                  </If>
                  <If when={parts().suffix}>
                    <UiText size="sm" color="foreground-muted" numberOfLines={1} class="shrink-0" testID={`subagents-track-row-facts-${props.row.id}-suffix`}>
                      {parts().suffix}
                    </UiText>
                  </If>
                </View>
              )}
            </If>
          </View>
          <View class="flex-row items-center gap-1" style={{ opacity: showAction(active()) ? 1 : 0, pointerEvents: showAction(active()) ? "auto" : "none" }}>
            {/* SubagentActionButton: a ToolbarButton (its frame takes the hover wash, its
                tooltip waits 300 ms) around a glyph in a fixed foregroundMuted (mutedIconColorMapping): no brightening. */}
            <IconButton
              icon="archive"
              size="small"
              compact={isCompact()}
              color="foreground-muted"
              hoverColor="foreground-muted"
              accessibilityLabel={`Archive ${label()}`}
              tooltip="Archive subagent"
              tooltipPlacement="top"
              tooltipDelay={TOOLTIP_DELAY.toolbar}
              testID={`subagents-track-archive-${props.row.id}`}
              disabled={archiving()}
              onPress={props.onArchive}
              // The glyph gives way to a spinner while it is archived.
              children={archiving() ? <Spinner size={iconButtonGlyphSize("small", isCompact())} color="foreground-muted" accessibilityLabel="Archiving" /> : undefined}
            />
          </View>
        </>
      )}
    </ComposerTrackRow>
  );
}

const DOT_OFFSET = -2;
const ALERT_OFFSET = -3;
const DOT_SIZE = STATUS_GEOMETRY.filledDot + 2;
const RING_OFFSET = DOT_OFFSET - (STATUS_GEOMETRY.ringFrame - DOT_SIZE) / 2;

function overlayDot(bucket: TrackBucket | null) {
  if (bucket === "failed") return "status-dot-danger" as const;
  if (bucket === "usage_limited") return "status-dot-warning" as const;
  if (bucket === "attention") return "status-dot-success" as const;
  return null;
}

/** The agent mark with the running ring, an 8 pt dot or the needs-input alert at its corner. */
function StatusIcon(props: { bucket: TrackBucket | null; backdrop: "surface1" | "surface2"; children: JSX.Element }) {
  return (
    <View class="relative shrink-0 items-center justify-center" style={{ width: 14, height: 14 }}>
      {props.children}
      <If when={props.bucket === "running"}>
        <View class="absolute" style={{ right: RING_OFFSET, bottom: RING_OFFSET }} role="progressbar" accessibilityLabel="Agent running">
          <StatusRing backdrop={props.backdrop} />
        </View>
      </If>
      <If when={overlayDot(props.bucket)}>
        {(color) => (
          <View
            class={`absolute rounded-(--radius-round) border bg-${color()} border-${props.backdrop}`}
            style={{ right: DOT_OFFSET, bottom: DOT_OFFSET, width: DOT_SIZE, height: DOT_SIZE }}
          />
        )}
      </If>
      <If when={props.bucket === "needs_input"}>
        <View
          class="absolute items-center justify-center rounded-(--radius-round) bg-status-dot-warning"
          style={{ right: ALERT_OFFSET, bottom: ALERT_OFFSET, width: STATUS_GEOMETRY.alert, height: STATUS_GEOMETRY.alert }}
        >
          <Icon name="circle-alert" size={STATUS_GEOMETRY.alert} color="surface0" />
        </View>
      </If>
    </View>
  );
}
