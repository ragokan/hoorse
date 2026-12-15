// The app's WebSocket on a slow network, on the phone (hosts/websocket.ts, client/daemon-client-websocket-transport.ts). The
// probe app (ws-backpressure-probe-app.tsx) runs inside the app on the Android emulator and dials two throwaway
// loopback-only fixture servers on the Mac. scripts/ws-backpressure.sh starts them and runs this test.
// Each connection path reports the medians of five runs: sends, peak buffer, upload time, timers used,
// and how late a 16 ms timer ran (the UI's frame time).
//   scripts/ws-backpressure.sh
import { type App, expect, open, test } from "nsh/test";

const lines = (app: App) => app.texts().filter((text) => text.startsWith("wsbp:"));

test("a burst, an upload and a flood on a slow network", async () => {
  // A test's app reaches the network only when it is asked to.
  const app = await open("./ws-backpressure-probe-app.tsx", { platform: "android", network: "live" });
  await app.waitUntil(() => lines(app).some((text) => /wsbp: (done|error)/.test(text)), { timeout: 540_000 });
  const result = lines(app);
  for (const line of result) console.log(`N27 device ${line}`);
  app.dispose();
  expect(result.join("\n")).not.toContain("wsbp: error");
  expect(result.filter((line) => line.includes("smoke=ok"))).toHaveLength(3);
}, 600_000);
