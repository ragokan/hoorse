// A file dragged from the Files tree into the composer: the payload (what the default's HTML5 drag carries) and
// the attachment it names, resolved by the composer's drop sink with `resolveFolderFileDrop`'s host+folder check.
// NSH has no drag-source API (only the onFileDrop destination), so the tree drives this with an
// in-app pan drag (features/files): press a row, drag, release over the session. The payload is
// the default's, so a real NSH drag source can replace the pan later without touching the sink.
import { createAnimatedValue, signal, untracked, type AnimatedValue, type Point } from "nsh";
import type { FolderFileSelection } from "../../core";

export interface FolderFileDragPayload {
  version: 1;
  serverId: string;
  folderId: string;
  attachment: { kind: "folder_file"; path: string; selection: FolderFileSelection };
}

export function createFolderFileDragPayload(input: {
  serverId: string;
  folderId: string;
  path: string;
  selection?: FolderFileSelection;
}): FolderFileDragPayload {
  return {
    version: 1,
    serverId: input.serverId,
    folderId: input.folderId,
    attachment: {
      kind: "folder_file",
      path: input.path.trim().replace(/^\.\//, ""),
      selection: input.selection ?? { kind: "whole_file" },
    },
  };
}

/** The payload's attachment when it names this composer's host and folder, else null. */
export function resolveFolderFileDrop(
  payload: FolderFileDragPayload,
  target: { serverId: string; folderId: string },
): FolderFileDragPayload["attachment"] | null {
  return payload.serverId === target.serverId && payload.folderId === target.folderId ? payload.attachment : null;
}

// ---- the in-app drag in flight ----

interface BoundsRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TreeDrag {
  source?: symbol;
  payload: FolderFileDragPayload;
  /** The row's name, for the drag preview. */
  name: string;
  /** Where the press landed, in surface points. */
  origin: Point;
  panX: AnimatedValue;
  panY: AnimatedValue;
}

interface TreeDropTarget {
  bounds: BoundsRect | null;
  canDrop(payload: FolderFileDragPayload): boolean;
  drop(payload: FolderFileDragPayload): void;
}

const activeDrag = signal<TreeDrag | null>(null);
const targets = new Set<TreeDropTarget>();

export function treeDrag(): TreeDrag | null {
  return activeDrag();
}

/** Each session view owns its listener and the rectangle measured for the current drag. */
export function registerTreeDragDrop(input: Omit<TreeDropTarget, "bounds">) {
  const target: TreeDropTarget = { ...input, bounds: null };
  targets.add(target);
  return {
    setBounds(drag: TreeDrag, bounds: BoundsRect | null) {
      // A delayed measurement from a finished drag or an unmounted view cannot accept a drop.
      if (untracked(activeDrag) === drag && targets.has(target)) target.bounds = bounds;
    },
    dispose: () => { targets.delete(target); },
  };
}

export function beginTreeDrag(input: { payload: FolderFileDragPayload; name: string; origin: Point; source?: symbol }): TreeDrag {
  if (untracked(activeDrag)) cancelTreeDrag();
  const drag: TreeDrag = { ...input, panX: createAnimatedValue(0), panY: createAnimatedValue(0) };
  activeDrag.set(drag);
  return drag;
}

/** Abandons the current drag, or only the given row's drag when the row goes away. */
export function cancelTreeDrag(drag?: TreeDrag): void {
  if (drag && untracked(activeDrag) !== drag) return;
  for (const target of targets) target.bounds = null;
  activeDrag.set(null);
}

function inside(point: Point, bounds: BoundsRect): boolean {
  return point.x >= bounds.x && point.x <= bounds.x + bounds.width && point.y >= bounds.y && point.y <= bounds.y + bounds.height;
}

/** Deliver to the eligible view under the pointer. The drag ends even when no target accepts it. */
export function finishTreeDrag(release: Point, drag = untracked(activeDrag)): FolderFileDragPayload | null {
  if (!drag || drag !== untracked(activeDrag)) return null;
  const target = [...targets].findLast((view) =>
    view.bounds && inside(release, view.bounds) && view.canDrop(drag.payload),
  );
  cancelTreeDrag(drag);
  if (!target) return null;
  target.drop(drag.payload);
  return drag.payload;
}
