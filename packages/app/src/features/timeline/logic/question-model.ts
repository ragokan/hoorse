import type { QuestionCard, ToolCallDetail } from "../../../core/index";
import type { AgentToolCallItem, StreamItem } from "./stream-types";

type QuestionCardItem = AgentToolCallItem & {
  payload: { data: { detail: QuestionCard } };
};

export function isQuestionCard(item: StreamItem): item is QuestionCardItem;
export function isQuestionCard(item: ToolCallDetail | undefined): item is QuestionCard;
export function isQuestionCard(item: StreamItem | ToolCallDetail | undefined): boolean {
  if (!item) return false;
  if ("type" in item) return item.type === "question";
  return (
    item.kind === "tool_call" &&
    item.payload.source === "agent" &&
    item.payload.data.detail.type === "question"
  );
}
