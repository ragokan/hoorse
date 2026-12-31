// The optional title: a filled field as wide as the composer, its text on the composer's own text rail.
import { View } from "nsh";
import { isNative } from "../../app";
import { BareInput, cx, editingTextEntry, lineHeight, proseSpellCheck, sizingClass } from "../../ui";
import { composerTextInset } from "../composer";

export function NewSessionTitleField(props: {
  title: string;
  onChange: (title: string) => void;
  disabled: boolean;
  onNext: () => void;
}) {
  return (
    <View class="mb-3" testID="new-session-title-row">
      <BareInput
        {...editingTextEntry(isNative)}
        spellCheck={proseSpellCheck(isNative)}
        value={props.title}
        placeholder="Title (optional)"
        accessibilityLabel="Session title"
        testID="new-session-title-input"
        size="content"
        class={cx(
          "min-w-0 rounded-(--radius-control) bg-surface1 focus:bg-surface2",
          sizingClass("min-h", { touch: 44, pointer: 40 }),
          !isNative && lineHeight.content,
          props.disabled && "opacity-60",
        )}
        style={{ paddingHorizontal: composerTextInset() }}
        readonly={props.disabled}
        returnKeyType="next"
        submitBehavior="submit"
        onChange={(event) => props.onChange(event.value)}
        onSubmit={() => {
          if (!props.disabled) props.onNext();
        }}
      />
    </View>
  );
}
