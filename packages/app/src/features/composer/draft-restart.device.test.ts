// The composer on the phone after a restart with a large image (a draft's image file, draft-images.ts): a large PNG
// is attached to the idle session's draft and flushed, the drafts are dropped, and the dev composer reads the
// draft back (dev/DraftRestoreEntry.tsx). The image is back as a thumbnail, and the frame is the phone's.
//   scripts/device-test.sh android src/features/composer/draft-restart.device.test.ts
import { expect, open, test } from "nsh/test";

test("a large image attached before a restart is back as a thumbnail on the phone", async () => {
  const app = await open("./dev/DraftRestoreEntry.tsx", { platform: "android" });
  await app.waitFor("id:message-input");
  await app.waitFor("id:composer-attachment-tray");
  // The preview reads its file after the draft is back.
  await app.wait(1500);
  await app.screenshot("artifacts/mobile/android/n25-large-image-after-restart.png");
  expect(app.shows("id:composer-image-attachment-pill")).toBe(true);
  app.dispose();
});
