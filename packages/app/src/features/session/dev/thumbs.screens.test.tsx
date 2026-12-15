// Screenshot frames for reply images in a session: a prompt with wide and tall screenshot attachments and a
// reply of consecutive tall Markdown screenshots. The reply images are thumbnails like the tool-image strip.
//   scripts/device-test.sh android src/features/session/dev/thumbs.screens.test.tsx
//   nsh test --target web src/features/session/dev/thumbs.screens.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { TIMELINE_FIXTURE_IDS } from "../../timeline/dev/fixture";
import { pngSize, readPng } from "../../timeline/dev/png";
import { TOOL_IMAGE_TILE } from "../../timeline/logic/tool-image-tile";
import { FIXTURE_KEY, ROUTE_KEY } from "./Entry";

async function start(): Promise<App> {
  const options = {
    storage: { [ROUTE_KEY]: TIMELINE_FIXTURE_IDS.thumbs, [FIXTURE_KEY]: JSON.stringify({ thumbs: true }) },
    colorScheme: "dark" as const,
  };
  let app = await open("./Entry.tsx", options);
  await app.waitUntil(() => Boolean(app.storage()["harness.platform"]), { timeout: 30_000 });
  if (app.storage()["harness.platform"] === "web") {
    app.dispose();
    app = await open("./Entry.tsx", { ...options, width: 1280, height: 900 });
  }
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 30_000 });
  await app.waitFor("id:agent-stream-list", { timeout: 20_000 });
  return app;
}

const LIST = "id:agent-stream-list";

test("reply screenshots show as thumbnails in the transcript", async () => {
  using app = await start();
  await app.waitFor("id:user-message-image", { timeout: 15_000 });
  await app.waitUntil(() => app.count("id:markdown-image") >= 3, { timeout: 15_000 });
  await app.scroll(LIST, -3000);
  await app.wait(600);
  let shot: Uint8Array | null = null;
  try {
    shot = await app.screenshot(`artifacts/mobile/${app.storage()["harness.platform"] ?? "headless"}/thumbs.png`);
  } catch (error) {
    if (!/real platform|draws nothing|headless/i.test(String(error))) throw error;
  }
  expect(app.count("id:user-message-image")).toBe(2);
  for (let index = 0; index < app.count("id:markdown-image"); index++) {
    const box = app.layout(`id:markdown-image >> nth=${index}`)!;
    expect(box.width).toBeGreaterThan(0);
    expect(box.height).toBeGreaterThan(0);
    expect(box.width).toBeLessThanOrEqual(TOOL_IMAGE_TILE.width);
    expect(box.height).toBeLessThanOrEqual(TOOL_IMAGE_TILE.height);
  }
  if (shot) {
    // The tall screenshot is a green-to-yellow gradient: containing the whole image keeps both ends visible,
    // where the old full-width cover crop showed only the middle band (its top and bottom nearly the same colour).
    const platform = app.storage()["harness.platform"];
    const list = app.layout(LIST)!;
    const screenWidth = platform === "web" ? 1280 : (app.layout("id:session-header")?.width ?? list.width);
    const scale = pngSize(shot).width / screenWidth;
    const first = app.layout("id:markdown-image >> nth=0")!;
    const image = readPng(shot, { width: pngSize(shot).width, height: Math.ceil((first.y + first.height) * scale) });
    const pixel = (x: number, y: number): [number, number, number] => {
      const at = (Math.round(y * scale) * image.width + Math.round(x * scale)) * image.channels;
      return [image.data[at]!, image.data[at + 1]!, image.data[at + 2]!];
    };
    const centerX = first.x + first.width / 2;
    const top = pixel(centerX, first.y + first.height * 0.08);
    const bottom = pixel(centerX, first.y + first.height * 0.92);
    const delta = Math.max(Math.abs(top[0] - bottom[0]), Math.abs(top[1] - bottom[1]), Math.abs(top[2] - bottom[2]));
    expect(delta).toBeGreaterThan(50);
  }
});
