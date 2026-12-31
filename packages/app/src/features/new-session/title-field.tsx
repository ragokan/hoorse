// The optional title: the composer's first header row, its text on the composer's own text rail.
import { isNative } from "../../app";
import { BareInput, cx, editingTextEntry, lineHeight, proseSpellCheck } from "../../ui";

export function NewSessionTitleField(props: {
  title: string;
  onChange: (title: string) => void;
  disabled: boolean;
  onNext: () => void;
}) {
  return (
    <BareInput
      {...editingTextEntry(isNative)}
      spellCheck={proseSpellCheck(isNative)}
      value={props.title}
      placeholder="Title (optional)"
      accessibilityLabel="Session title"
      testID="new-session-title-input"
      size="content"
      class={cx("h-full min-w-0 flex-1 px-2", !isNative && lineHeight.content, props.disabled && "opacity-60")}
      readonly={props.disabled}
      returnKeyType="next"
      submitBehavior="submit"
      onChange={(event) => props.onChange(event.value)}
      onSubmit={() => {
        if (!props.disabled) props.onNext();
      }}
    />
  );
}
