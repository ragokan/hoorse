// keepFocus (list-focus.web.ts `keep`): the list takes the focus only from a pressed control that holds it. The
// held-press choreography itself cannot be written with the headless pointer, so the rule is tested on fake regions.
//   nsh test src/features/history/logic/keep-focus.test.ts
import { expect, test } from "nsh/test";
import { keepFocus } from "./keep-focus";

function fakeList() {
  let focused = 0;
  return { focus: () => void (focused += 1), focused: () => focused };
}
const region = (owns: boolean) => ({ owns: () => owns });

const cases: [string, readonly { owns(): boolean }[] | undefined, number][] = [
  ["a pressed control that holds the focus hands it to the list", [region(true)], 1],
  ["focus that moved elsewhere during the press (search) stays", [region(false)], 0],
  ["with no controls (a row press, empty space) the list takes the focus outright", undefined, 1],
  ["an empty control list holds nothing, so nothing moves", [], 0],
];

for (const [name, controls, focused] of cases) {
  test(name, () => {
    const list = fakeList();
    keepFocus(list, controls);
    expect(list.focused()).toBe(focused);
  });
}

test("any one of several controls holding the focus is enough (a row's Delete or its error alert)", () => {
  const delete_ = region(false);
  const alert = region(true);
  const list = fakeList();
  keepFocus(list, [delete_, alert]);
  expect(list.focused()).toBe(1);
  keepFocus(list, [delete_, region(false)]);
  expect(list.focused()).toBe(1);
});
