// The bundled font registration: it waits for NSH's family name, deduplicates the file, and maps Inter to Inter Variable.
//   nsh test src/ui/appearance/bundled-fonts.test.ts
import { expect, test } from "nsh/test";
import { BUNDLED_FONT_URLS, registerBundledFont } from "./bundled-fonts";

test("registerBundledFont waits for NSH's family name and keeps Inter Variable", async () => {
  let source = "";
  let release!: (value: { family: string }) => void;
  const gate = new Promise<{ family: string }>((resolve) => {
    release = resolve;
  });
  let settled = false;
  const pending = registerBundledFont("inter", (input) => {
    source = input;
    return gate;
  });
  void pending.then(() => {
    settled = true;
  });
  await Promise.resolve();
  expect(settled).toBe(false);
  expect(source).toBe(BUNDLED_FONT_URLS.inter);
  release({ family: "Inter Variable" });
  expect(await pending).toBe("Inter Variable");
  // A second request returns the registered family without calling NSH again.
  expect(await registerBundledFont("inter", () => Promise.reject(new Error("must not register again")))).toBe("Inter Variable");
});
