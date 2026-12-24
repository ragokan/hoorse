// ProjectIcon stays reactive: a light/dark switch recomputes the SVG source and prefetches it.
//   nsh test src/features/project-colour/icon-scheme.test.tsx
import { expect, open, test } from "nsh/test";

test("an SVG icon follows a light/dark colour-scheme switch", async () => {
  const prefetched: string[] = [];
  const app = await open("./dev/icon-entry.tsx", {
    platform: "macos",
    width: 200,
    height: 200,
    modules: { nsh: { "Image.prefetch": (src: string) => { prefetched.push(src); return Promise.resolve(); } } },
  });
  try {
    const decode = (uri: string) => decodeURIComponent(uri.slice(uri.indexOf(",") + 1));
    await app.waitFor("id:project-icon-source");
    await app.waitUntil(() => prefetched.length > 0);
    const initial = prefetched[0]!;
    // The app starts in its dark appearance; switching to light recomputes the SVG with the dark rules removed.
    expect(decode(initial)).toContain("#00ff00");
    await app.press("id:scheme-light");
    await app.waitUntil(() => prefetched.some((uri) => decode(uri).includes("#ff0000") && !decode(uri).includes("#00ff00")));
  } finally {
    app.dispose();
  }
});

test("an icon that does not load gives way to the project's initial", async () => {
  using app = await open("./dev/icon-entry.tsx", { platform: "macos", width: 200, height: 200 });
  await app.waitFor("id:project-icon-source");
  await app.failImages("data:image/svg+xml*");
  await app.waitFor("id:project-icon-fallback");
  expect(app.texts()).toContain("S");
});
