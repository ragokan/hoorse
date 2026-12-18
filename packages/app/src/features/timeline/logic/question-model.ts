import type { QuestionCard, ToolCallDetail } from "../../../core/index";
import type { StreamItem, ToolCallItem } from "./stream-types";

type QuestionCardItem = ToolCallItem & {
  payload: { data: { detail: QuestionCard } };
};

export function isQuestionCard(item: StreamItem): item is QuestionCardItem;
export function isQuestionCard(item: ToolCallDetail | undefined): item is QuestionCard;
export function isQuestionCard(item: StreamItem | ToolCallDetail | undefined): boolean {
  if (!item) return false;
  if ("type" in item) return item.type === "question";
  return item.kind === "tool_call" && item.payload.data.detail.type === "question";
}
