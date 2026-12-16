// P3 outline rail at history 2000: the rail's geometry (every pill, the hover preview) as one JSON line, and frames,
// for a before/after compare. Run natively (macOS window on the GUI build host only):
//   nsh test --target macos src/features/session/dev/p3-rail.screens.test.tsx   (writes artifacts/p3-rail/*.png)
import { open, test } from "nsh/test";
import { fixtureIds } from "../../../core/fixtures";

test("p3 rail frames", async () => {
  using app = await open("./Entry.tsx", {
    platform: "macos",
    width: 1400,
    height: 900,
    colorScheme: "dark",
    storage: {
      "@hoorse:dev/session-route": fixtureIds.longTimeline,
      "@hoorse:dev/session-fixture": "{}",
      "@hoorse:dev/session-big": "2000",
    },
  });
  await app.waitFor("id:session-composer", { timeout: 30_000 });
  try { await app.setViewport(1500, 900); } catch (error) { console.log("P3-RAIL setViewport: " + String(error).slice(0, 200)); }
  await app.wait(2500);
  const box = (query: string) => {
    const b = app.layout(query);
    return b ? [Math.round(b.x * 100) / 100, Math.round(b.y * 100) / 100, Math.round(b.width * 100) / 100, Math.round(b.height * 100) / 100] : null;
  };
  console.log("P3-RAIL screen " + JSON.stringify(box("id:session-screen")) + " rails " + app.count("id:chat-outline-rail"));
  await app.waitFor("id:chat-outline-rail", { timeout: 15_000 });
  const pills = app.count("id:chat-outline-pill");
  const rest = Array.from({ length: pills }, (_, i) => box("id:chat-outline-pill >> nth=" + i));
  await app.screenshot("artifacts/p3-rail/rest.png");
  await app.hover("id:chat-outline-pill >> nth=100");
  await app.waitFor("id:chat-outline-preview", { timeout: 5_000 });
  await app.wait(600);
  const hover = Array.from({ length: pills }, (_, i) => box("id:chat-outline-pill >> nth=" + i));
  await app.screenshot("artifacts/p3-rail/hover.png");
  console.log("P3-GEOM " + JSON.stringify({ pills, rail: box("id:chat-outline-rail"), preview: box("id:chat-outline-preview"), rest, hover }));
}, 120_000);
