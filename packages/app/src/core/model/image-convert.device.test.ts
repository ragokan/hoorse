// The converter draws with the platform's own canvas, which a browser's does not stand in for: macOS and iOS gave an
// empty picture where the web gave the image.
//   scripts/device-test.sh ios src/core/model/image-convert.device.test.ts
//   scripts/device-test.sh android src/core/model/image-convert.device.test.ts
import { expect, open, test } from "nsh/test";

test("an image the model cannot read becomes a PNG with its picture; one that does not decode is refused", async () => {
  const app = await open("./dev/ImageConvertEntry.tsx");
  await app.waitFor("text:damaged");
  expect(app.texts()).toEqual(["whole: converted", "damaged: refused"]);
  app.dispose();
});
