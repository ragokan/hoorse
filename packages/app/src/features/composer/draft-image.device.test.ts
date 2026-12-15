// A draft's 3 MiB image on the phone (draft.ts, draft-images.ts). The probe app (draft-image-probe-app.tsx)
// runs inside the app on the Android emulator, where there is a data folder, and shows the medians of five runs:
// attaching the image, the checkpoint write per keystroke while typing, and the restart's time to the
// hydrated draft and to its preview.
//   scripts/device-test.sh android src/features/composer/draft-image.device.test.ts
import { type App, expect, open, test } from "nsh/test";

const line = (app: App) => app.texts().find((text) => text.startsWith("draftimg:")) ?? "";

test("a 3 MiB image on a phone: the checkpoint write while typing, and the restart", async () => {
  const app = await open("./draft-image-probe-app.tsx", { platform: "android" });
  await app.waitUntil(() => /draftimg: (done|error)/.test(line(app)), { timeout: 240_000 });
  const result = line(app);
  console.log(`N25 device ${result}`);
  app.dispose();
  expect(result).toContain("draftimg: done");
  // The restored preview came back, from its file.
  expect(result).not.toContain("previewMs=-1");
});
