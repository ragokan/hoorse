// The press area of the shared text fields and the search field (FieldPressEntry.tsx): a press on a field's box focuses
// its input, on every chrome. The press is made by testID, because a touch in the headless host reaches no press handler.
// The touch slop's values are checked in hit-slop.test.ts.
//   nsh test src/ui/controls/dev/field-press.test.tsx
import { expect, open, test } from "nsh/test";

const ENTRY = "./FieldPressEntry.tsx";
const WIDE = { platform: "macos" as const, width: 900, height: 1000 };
const FIELDS = ["field", "field-xs", "field-sm", "settings", "sheet", "search"] as const;

test("a press on any field's box focuses its input, on every chrome and on the search field", async () => {
  const app = await open(ENTRY, WIDE);
  await app.waitFor("id:neutral");
  const failing: string[] = [];
  for (const [index, field] of FIELDS.entries()) {
    const letter = String.fromCharCode(97 + index);
    await app.press("id:neutral");
    const reason = await app.press("id:box-" + field).then(() => "", (error: unknown) => String((error as Error).message ?? error).split("\n")[0]);
    await app.keyboard.press(letter);
    if (reason) failing.push(field + ": press failed: " + reason);
    else if (!app.texts().includes(field + ":" + letter)) failing.push(field + ": typed nowhere");
    await app.clear("id:input-" + field);
  }
  expect(failing).toEqual([]);
  app.dispose();
}, 300_000);
