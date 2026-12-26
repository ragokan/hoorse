// The Board's small figures: an item's kind glyph and the diff in green and red.
import { View } from "nsh";
import type { BoardItem } from "@hoorse/protocol/board";
import type { ColorToken, IconName } from "../../ui";
import { stateColor } from "../work/format";
import { TABULAR, WorkText } from "../work/text";
import { diffWords } from "./item/format";
import { boardLine } from "./line";

/** The glyph and color of an item's kind and state. */
export function kindGlyph(item: Pick<BoardItem, "kind" | "state">): { name: IconName; color: ColorToken } {
  const color = stateColor(item.kind, item.state);
  if (item.kind === "pr") {
    return { name: item.state === "merged" ? "git-merge" : item.state === "draft" ? "git-pull-request-draft" : "git-pull-request", color };
  }
  return { name: item.state === "open" ? "circle-dot" : "circle-check", color };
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
