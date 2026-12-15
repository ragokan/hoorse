// File drops on the session (the source's FileDropZone): dropping local files on the session
// screen attaches them to its composer. It needs the session's Composer to hand its drop sink to
// the screen (Composer forwards `registerDropSink` to its SessionComposer). Headless (`dropFiles`
// is a headless step) and on a Mac:
//   nsh test src/features/session/dev/session.drop.test.tsx
//   nsh test --target macos src/features/session/dev/session.drop.test.tsx
import { expect, open, test } from "nsh/test";
import { fixtureIds } from "../../../core/fixtures";

const ROUTE_KEY = "@hoorse:dev/session-route";

test("files dropped on the session attach to its composer", async () => {
  const app = await open("./Entry.tsx", {
    platform: "macos",
    width: 1280,
    height: 900,
    storage: { [ROUTE_KEY]: fixtureIds.idle },
  });
  await app.waitFor("id:session-composer");
  const uri = `file://${decodeURIComponent(new URL(import.meta.url).pathname)}`;
  // The draft hydrates after the composer paints; a drop before that is refused silently, so
  // keep dropping until the attachment lands (and surface a composer error if one is shown).
  let attached = false;
  for (let attempt = 0; attempt < 30 && !attached; attempt++) {
    await app.dropFiles("id:session-screen", [uri]);
    try {
      await app.waitFor("id:composer-file-attachment-pill", { timeout: 400 });
      attached = true;
    } catch {
      const texts = app.texts();
      if (texts.some((text) => /too large|failed|error|ENOENT|not found/i.test(text)))
        throw new Error(`drop refused: ${JSON.stringify(texts)}`);
    }
  }
  expect(attached).toBe(true);
  app.dispose();
});
