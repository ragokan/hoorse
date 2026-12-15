import type { ToolImage } from "../../../core";
import type { GroupableItem } from "./grouping";

export function collectToolImages(calls: readonly GroupableItem[]): ToolImage[] {
  const result: ToolImage[] = [];
  const seen = new Set<string>();
  for (const call of calls) {
    if (call.kind !== "tool_call") continue;
    for (const image of call.images ?? []) {
      if (image.kind === "image") {
        if (seen.has(image.uri)) continue;
        seen.add(image.uri);
      }
      result.push(image);
    }
  }
  return result;
}
