// The Board's small figures: an item's kind glyph and the diff in green and red.
import { View } from "nsh";
import type { BoardItem } from "@hoorse/protocol/board";
import type { ColorToken, IconName } from "../../ui";
import { WorkText } from "../work/text";
import { diffWords } from "./item/format";
import { boardLine } from "./line";
import { TABULAR } from "./project/tab";

/** The glyph and color of an item's kind and state. */
export function kindGlyph(item: Pick<BoardItem, "kind" | "state">): { name: IconName; color: ColorToken } {
  if (item.kind === "pr") {
    if (item.state === "merged") return { name: "git-merge", color: "status-merged" };
    if (item.state === "draft") return { name: "git-pull-request-draft", color: "foreground-muted" };
    if (item.state === "closed") return { name: "git-pull-request", color: "status-dot-danger" };
    return { name: "git-pull-request", color: "status-dot-success" };
  }
  return item.state === "open" ? { name: "circle-dot", color: "status-dot-success" } : { name: "circle-check", color: "status-merged" };
}

/** "+412 −268" in green and red, with thousands separators. */
export function DiffFigure(props: { item: Pick<BoardItem, "added" | "removed"> }) {
  return (
    <If when={diffWords(props.item)}>
      {(diff) => (
        <View class="flex-row items-center gap-1">
          <WorkText size={boardLine("secondary")} color="status-dot-success" style={TABULAR}>
            {diff().added}
          </WorkText>
          <WorkText size={boardLine("secondary")} color="status-dot-danger" style={TABULAR}>
            {diff().removed}
          </WorkText>
        </View>
      )}
    </If>
  );
}
