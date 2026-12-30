// The field passes its text-entry props to its Input, as the Appearance size fields spread editingTextEntry(isNative):
// autoCorrect and autoCapitalize as given, else autocorrect off and capitals none.
//   nsh test src/ui/controls/dev/fields.test.tsx
import { expect, test } from "nsh/test";
import { textEntryInputProps } from "../fields";

test("TextField passes autoCorrect and autoCapitalize through; off and none by default", () => {
  expect(textEntryInputProps({})).toEqual({ autoCorrect: false, autoCapitalize: "none" });
  expect(textEntryInputProps({ autoCorrect: true, autoCapitalize: "sentences" })).toEqual({ autoCorrect: true, autoCapitalize: "sentences" });
  expect(textEntryInputProps({ autoCorrect: false, autoCapitalize: "characters" })).toEqual({ autoCorrect: false, autoCapitalize: "characters" });
});

test("several lines of prose are spell checked on the Mac; code, one line and a field that can't be edited are not", () => {
  expect(textEntryInputProps({ multiline: true }, false).spellCheck).toBe(true);
  // A phone's system decides.
  expect(textEntryInputProps({ multiline: true }, true).spellCheck).toBe(undefined);
  for (const props of [{}, { multiline: true, mono: true }, { multiline: true, readonly: true }, { multiline: true, disabled: true }]) {
    expect(textEntryInputProps(props, false).spellCheck).toBe(undefined);
  }
});
