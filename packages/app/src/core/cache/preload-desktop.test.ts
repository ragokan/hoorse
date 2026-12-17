// Desktop preload through createCore and NSH's platform/network: on macOS a remote host starts
// the preload and the local daemon does not; Low Data Mode stops it on the Mac too. Headless.
import { expect, open, test, type App } from "nsh/test";

const line = (app: App, prefix: string) => app.texts().find((text) => text.startsWith(prefix)) ?? "";
const pages = (app: App) => Number(/PAGES (\d+)/.exec(line(app, "FIXTURE"))?.[1] ?? NaN);

test("on macOS createCore starts the preload for a remote host only", async () => {
  using app = await open("./preload-desktop-probe.tsx", { clock: {}, platform: "macos" });
  await app.waitUntil(() => line(app, "STARTS").includes("ADDED host_"), { timeout: 2000 });
  await app.waitUntil(() => line(app, "STARTS").includes("remote=1"), { timeout: 2000 });
  expect(line(app, "STARTS")).toContain("local=0");
});

test("on a phone createCore still starts the preload for the local host and remote hosts", async () => {
  using app = await open("./preload-desktop-probe.tsx", { clock: {}, platform: "ios" });
  await app.waitUntil(() => {
    const text = line(app, "STARTS");
    return text.includes("local=1") && text.includes("remote=1");
  }, { timeout: 2000 });
});

test("on macOS Low Data Mode stops the preload and turning it off starts it", async () => {
  using app = await open("./preload-desktop-probe.tsx", { clock: {}, platform: "macos" });
  await app.waitUntil(() => line(app, "FIXTURE").startsWith("FIXTURE ready"), { timeout: 2000 });
  await app.setNetworkState({ constrained: true });
  await app.waitUntil(() => line(app, "REDUCED") === "REDUCED yes", { timeout: 2000 });
  await app.press("id:start-preload");
  await app.wait(300);
  expect(pages(app)).toBe(0);
  await app.setNetworkState({ constrained: false });
  await app.waitUntil(() => line(app, "REDUCED") === "REDUCED no", { timeout: 2000 });
  await app.waitUntil(() => pages(app) > 0, { timeout: 3000 });
});
