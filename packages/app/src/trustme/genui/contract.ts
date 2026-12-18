// The lightweight contract between the shared timeline (tool-part rendering) and Trustme's lazy
// GenUI renderer. Imported by Trustme's index.ts and by shared code only as a type; the renderer
// itself lives behind the dynamic import in slot.tsx.
import type { JSX } from "nsh";
import type { ToolImage } from "../../core";

export type GenuiSlotStatus = "executing" | "running" | "completed" | "failed" | "canceled";

export interface GenuiSlotProps {
  toolName: string;
  /** The tool call's raw input (the stored UI), when known. */
  args?: unknown;
  status: GenuiSlotStatus;
  /** The timeline row id (`<messageID>:tool:<partId>`). */
  itemId: string;
  /** The assistant message holding the tool part. */
  messageId?: string;
  error?: unknown;
  /** The call's result images (show_image draws them; the timeline's thumbnail strip stays off under these rows). */
  images?: readonly ToolImage[];
  /** The call's result metadata (show_image's sizes and caption). */
  metadata?: Record<string, unknown>;
}

export interface GenuiBuild {
  /** Whether a tool name is one of Trustme's UI tools (render_spec, show_widget, edit_widget, show_image). */
  isTool(name: string): boolean;
  /** The lazy loading slot the timeline renders for a GenUI tool part. */
  Slot: (props: GenuiSlotProps) => JSX.Element;
}
