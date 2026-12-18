// The NSH DiffView's parts as the app dresses them: the Git tab's file diff and the timeline's tool diffs.
import { codeFontStyle } from "../appearance";
import { resolvedWeightClass } from "./weights";

/** The weight of the code face at the user's offset, the well, the theme's own green and red for the rows, their changed words and the gutter's signs. Tracked. */
export function diffViewClasses() {
  return {
    content: resolvedWeightClass(codeFontStyle().fontWeight),
    gutter: "bg-surface-well",
    separator: "bg-surface-well",
    fileHeader: "bg-surface-well",
    lineAdded: "bg-diff-add-line",
    lineDeleted: "bg-diff-remove-line",
    wordAdded: "bg-diff-add-highlight",
    wordDeleted: "bg-diff-remove-highlight",
    indicatorAdded: "text-diff-addition",
    indicatorDeleted: "text-diff-deletion",
  };
}
