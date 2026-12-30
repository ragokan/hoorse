// Badge wide, filled 44 pt title field on compact.
import { View } from "nsh";
import { isNative } from "../../app";
import { BareInput, cx, editingTextEntry, lineHeight, proseSpellCheck } from "../../ui";

export function NewSessionTitleField(props: {
  title: string;
  onChange: (title: string) => void;
  disabled: boolean;
  onNext: () => void;
}) {
  return (
    <View class="mb-2" testID="new-session-title-row">
      <BareInput
        {...editingTextEntry(isNative)}
        spellCheck={proseSpellCheck(isNative)}
        value={props.title}
        placeholder="Title (optional)"
        accessibilityLabel="Session title"
        testID="new-session-title-input"
        class={cx(
          "min-w-0 max-md:min-h-11 max-md:rounded-(--radius-control) max-md:bg-surface1 max-md:px-3 max-md:focus:bg-surface2",
          "md:min-h-7 md:rounded-(--radius-control) md:px-2 md:focus:bg-surface1",
          lineHeight.base,
          props.disabled && "opacity-60",
        )}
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
