// The appearance provider on a headless run: setTheme rejects the theme's syntax group there, and the provider
// must still draw its children.
//   nsh test src/ui/appearance/dev/provider.test.tsx
import { expect, open, test } from "nsh/test";

const ENTRY = "./ProviderEntry.tsx";

test("the provider draws its children though setTheme rejects the code colours", async () => {
  const app = await open(ENTRY, { platform: "macos", width: 900, height: 700 });
  await app.waitFor("text:Provider ready");
  app.dispose();
});
