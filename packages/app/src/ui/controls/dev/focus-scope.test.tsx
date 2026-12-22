// Shortcuts that yield to typing, over every shared text input (FocusScopeEntry.tsx): Escape Escape and Cmd+[ run
// nothing while one has the focus and work again once it is left, and the Escapes that close things still do.
//   nsh test src/ui/controls/dev/focus-scope.test.tsx
import { expect, open, test, type App } from "nsh/test";

const ENTRY = "./FocusScopeEntry.tsx";
const WINDOW = { platform: "macos" as const, width: 900, height: 900 };

const says = (app: App, line: string) => app.waitUntil(() => app.texts().includes(line));
const count = (app: App, name: string) => app.texts().find((line) => line.startsWith(name + ":"));

// Cmd+[ first: Escape leaves a field that has no Escape of its own.
async function shortcuts(app: App) {
  await app.keyboard.press("mod+[");
  await app.keyboard.press("escape");
  await app.keyboard.press("escape");
}

// A fresh app per input: a lone Escape waits a while for its pair, which would reach the next input's round.
for (const input of ["text-field", "search-field", "search-input", "bare-input"]) {
  test(`Escape Escape and Cmd+[ do nothing while ${input} has the focus, and work once it is left`, async () => {
    using app = await open(ENTRY, WINDOW);
    // Typing focuses the input.
    await app.type(`id:${input}`, "a");
    await shortcuts(app);
    await app.press("id:neutral");
    expect([count(app, "interrupt"), count(app, "previous")]).toEqual(["interrupt:0", "previous:0"]);
    // The input with its own Escape took both presses.
    expect(count(app, "closed")).toBe(input === "bare-input" ? "closed:2" : "closed:0");
    await shortcuts(app);
    await says(app, "interrupt:1");
    await says(app, "previous:1");
  });
}

test("the composer keeps its own scope, and a field that goes while focused gives the scope back", async () => {
  using app = await open(ENTRY, WINDOW);
  await app.waitFor("id:neutral");
  await app.type("id:composer-like", "a");
  await says(app, "scope:message-input");
  await app.type("id:text-field", "a");
  await says(app, "scope:editable");
  await app.type("id:composer-like", "a");
  await says(app, "scope:message-input");
  await app.press("id:neutral");
  await says(app, "scope:other");
  await app.type("id:leaving-field", "a");
  await says(app, "scope:editable");
  await app.keyboard.press("enter");
  await app.waitFor("id:leaving-field", { state: "gone" });
  await says(app, "scope:other");
});

test("Escape still closes Settings from a focused field", async () => {
  using app = await open(ENTRY, WINDOW);
  await app.press("id:open-settings");
  await app.type("id:text-field", "a");
  await app.keyboard.press("escape");
  await says(app, "settings:1");
});
