// The composer keeps its focus when the third line mounts the expand button. The button overflows the editor's layout-only
// wrappers; on a nightly that made Android create their native views late, moved the focused input into the new parent
// and dropped the next key. New session, Session and the side chat's sheet each type two lines, press Enter and type a
// letter without focusing the input again.
//   scripts/device-test.sh android src/features/composer/dev/composer-focus.device.test.tsx
// at 384 dp (wm size 1080x2340, wm density 450: a test phone) and at the emulator's own 411 dp.
import { expect, open, test } from "nsh/test";

const FIXTURES = "../../../../dev/MobileFixtureApp.tsx";
const SESSION = "../../session/dev/Entry.tsx";
const ROUTE = "@hoorse:app/last-route";
const DRAFT = "First line\nSecond line";
const SHOT = "artifacts/mobile/android/composer-focus-";

// Lines of these scripts are taller than the placeholder's Latin ones, two of them up to 3.9 of its. Headless runs lay every
// script out at one line height, so only a phone (or its simulator) tells.
test("Expand waits for the third line in scripts with tall lines", async () => {
  using app = await open(SESSION, { colorScheme: "dark" });
  const expand = "id:composer-fullscreen-enter";
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 30000 });
  await app.waitFor("id:message-input");
  const shown: [string, number][] = [];
  const wanted: [string, number][] = [];
  const check = async (text: string, count: number) => {
    await app.clear("id:message-input");
    await app.type("id:message-input", text);
    await app.wait(200);
    shown.push([text, app.count(expand)]);
    wanted.push([text, count]);
  };
  for (const line of ["One line", "हिन्दी में", "தமிழில்", "ខ្មែរ", "မြန်မာ", "བོད་སྐད"]) {
    await check(line, 0);
    await check(`${line}\n${line}`, 0);
    await check(`${line}\n${line}\n${line}`, 1);
  }
  expect(shown).toEqual(wanted);
}, 90_000);

for (const where of ["new-session", "session", "side-chat"] as const) {
  test(`android: the ${where} composer keeps its focus through the third line`, async () => {
    using app =
      where === "new-session"
        ? await open(FIXTURES, { storage: { [ROUTE]: JSON.stringify({ kind: "new", hostId: "local" }) }, colorScheme: "dark" })
        : await open(SESSION, { colorScheme: "dark" });
    await app.waitFor("id:launch-cover", { state: "gone", timeout: 30000 });
    if (where === "new-session") {
      const drawer = "id:mobile-panel-agent-list";
      if (app.count(drawer) > 0) {
        // A compact cold launch opens the drawer over the composer.
        await app.waitUntil(() => app.viewStyle(drawer)?.effectiveOpacity === 1);
        await app.press("id:sidebar-close");
        await app.waitUntil(() => (app.viewStyle(drawer)?.effectiveOpacity ?? 0) === 0);
      }
    } else {
      await app.waitFor("id:session-screen");
    }
    if (where === "side-chat") {
      await app.waitFor("id:side-chat-availability");
      await app.waitUntil(() => app.enabled("id:side-chat-availability"));
      await app.press("id:side-chat-availability");
      await app.waitFor("id:side-chat-session");
    }
    const scope = where === "side-chat" ? "id:side-chat-session >> " : "";
    const input = `${scope}id:message-input`;
    const expand = `${scope}id:composer-fullscreen-enter`;
    await app.waitFor(input);
    await app.wait(450);
    await app.type(input, DRAFT);
    expect(app.value(input)).toBe(DRAFT);
    expect(app.shows(expand)).toBe(false);
    await app.keyboard.press("enter");
    await app.waitFor(expand);
    await app.wait(450);
    await app.keyboard.press("shift+t");
    expect(app.value(input)).toBe(`${DRAFT}\nT`);
    await app.screenshot(`${SHOT}${where}.png`);
  }, 90_000);
}
