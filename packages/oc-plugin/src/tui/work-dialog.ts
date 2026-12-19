// The Attention dialog for the TUI sidebar: OpenCode's own confirm dialog showing one `needs_user`
// item. Dismiss sends needs.resolve through the plugin RPC; Close and esc leave the item as it is.
import type { Plugin } from "@opencode/plugin/tui";
import type { WorkNeed } from "../work/shared";

/** "just now", "12 minutes ago", "1 hour ago", "3 days ago", "2 months ago". */
export function relativeAge(created: number, now: number): string {
  const seconds = Math.max(0, Math.floor((now - created) / 1000));
  if (seconds < 45) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} day${days === 1 ? "" : "s"} ago`;
  const months = Math.floor(days / 30);
  return `${months} month${months === 1 ? "" : "s"} ago`;
}

/** The RPC client's method that dismisses a need. */
export interface DismissClient {
  "annotations.apply"(input: {
    sessionID: string;
    ops: { op: "needs.resolve"; id: string }[];
  }): Promise<unknown>;
}

export interface OpenNeedDialogInput {
  sessionID: string;
  need: Pick<WorkNeed, "id" | "title" | "detail" | "agent" | "created">;
  sessionTitle?: string;
  context: Pick<Plugin.Context, "ui">;
  rpc: DismissClient;
  now?: () => number;
}

/** Shows the Attention dialog for one item; resolves once the dialog is closed and a dismiss sent. */
export async function openNeedDialog(input: OpenNeedDialogInput): Promise<void> {
  const { context, need, sessionID } = input;
  const source = [
    ...(need.agent ? [need.agent] : []),
    relativeAge(need.created, input.now?.() ?? Date.now()),
    ...(input.sessionTitle ? [input.sessionTitle] : []),
  ].join(" · ");
  const dismiss = await context.ui.dialog.confirm({
    title: need.title,
    message: [need.detail, `From ${source}`].filter(Boolean).join("\n\n"),
    label: { confirm: "Dismiss", cancel: "Close" },
  });
  if (!dismiss) return;
  try {
    await input.rpc["annotations.apply"]({
      sessionID,
      ops: [{ op: "needs.resolve", id: need.id }],
    });
  } catch {
    context.ui.toast.show({ variant: "error", message: "Could not dismiss the item" });
  }
}
