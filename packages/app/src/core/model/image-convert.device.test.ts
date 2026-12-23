// The converter draws with the platform's own canvas, which a browser's does not stand in for: from a `blob:` URI or a
// `data:` URI of a few kilobytes the Mac's gives an empty picture and no error.
//   nsh test --target macos --headless src/core/model/image-convert.device.test.ts
//   scripts/device-test.sh ios src/core/model/image-convert.device.test.ts
//   scripts/device-test.sh android src/core/model/image-convert.device.test.ts
import { expect, open, test } from "nsh/test";

test("an image the model cannot read becomes a PNG with its picture; one that does not decode is refused", async () => {
  const app = await open("./dev/ImageConvertEntry.tsx");
  await app.waitFor("text:files left: 0");
  expect(app.texts()).toEqual(["whole: converted", "damaged: refused", "files left: 0"]);
  app.dispose();
});
