// A settled question, as the timeline keeps it.
import { View } from "nsh";
import { Icon } from "../../../ui/icons/Icon";
import { UiText } from "../../../ui/text";
import type { QuestionCard } from "../../../core/index";
import { Markdown } from "../markdown/markdown";

const LABELS: Record<QuestionCard["outcome"], string> = {
  answered: "Answered",
  dismissed: "Dismissed",
  canceled: "Canceled",
  failed: "Question failed",
  unavailable: "Answer unavailable",
};

/** The card around a settled question in the timeline: a `border-accent` hairline, radius 11, padding 12 × 9, my 8. */
export function QuestionAnswerCard(props: { detail: QuestionCard }) {
  return (
    <View testID="question-answer-card" class="my-2 min-w-0 rounded-(--radius-legacy-11) border border-border-accent px-3 py-[9px]">
      <QuestionAnswerContent detail={props.detail} />
    </View>
  );
}

function occurrenceKeys(values: readonly string[]): { key: string; value: string }[] {
  const seen = new Map<string, number>();
  return values.map((value) => {
    const occurrence = seen.get(value) ?? 0;
    seen.set(value, occurrence + 1);
    return { key: `${value}:${occurrence}`, value };
  });
}

function QuestionAnswers(props: { field: QuestionCard["questions"][number] }) {
  return (
    <>
      {props.field.answers.length === 0 ? (
        <UiText size="content" color="foreground-muted" leading="content" selectable>
          No answer
        </UiText>
      ) : (
        <View class="gap-1">
          {occurrenceKeys(props.field.answers).map(({ value }) =>
            props.field.optionLabels.includes(value) ? (
              <Markdown text={value} compact="compact" />
            ) : (
              <UiText size="content" leading="content" selectable>
                {value}
              </UiText>
            ),
          )}
        </View>
      )}
    </>
  );
}

export function QuestionAnswerContent(props: { detail: QuestionCard }) {
  const answered = () => props.detail.outcome === "answered";
  const showNotice = () => props.detail.outcome === "failed" || props.detail.outcome === "unavailable";
  return (
    <View testID="question-answer-content" class="min-w-0 gap-1">
      <View class="flex-row items-center gap-1.5">
        <Icon name={answered() ? "check" : "x"} size={12} color={answered() ? "status-success" : "foreground-muted"} />
        <UiText size="meta" color="foreground-muted" weight="semibold">
          {LABELS[props.detail.outcome]}
        </UiText>
      </View>
      {props.detail.questions.map((field) => (
        <View class="min-w-0 gap-1" testID="question-answer-field">
          <Markdown text={field.question} compact="compact" muted="secondary" />
          {answered() ? <QuestionAnswers field={field} /> : null}
        </View>
      ))}
      {showNotice() && props.detail.notice ? (
        <UiText size="content" color="foreground-muted" leading="content" selectable>
          {props.detail.notice}
        </UiText>
      ) : null}
    </View>
  );
}