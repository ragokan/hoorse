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
