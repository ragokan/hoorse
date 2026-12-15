// `watchAppState` over NSH's own lifecycle, network and wakes (hosts/app-state.ts): a phone resumes
// its hosts on coming back and retries them when the network returns; the Mac dials offline hosts
// on coming to the front. Headless.
import { expect, open, test } from "nsh/test";

const logOf = (texts: string[]) => (texts.find((text) => text.startsWith("LOG")) ?? "").slice(4).trim();

test("a phone: hidden, resumed, and retried when the network comes back", async () => {
  const app = await open("./AppStateProbe.tsx", { platform: "ios" });
  await app.waitUntil(() => logOf(app.texts()) === "visible:true opened");
  await app.setLifecycle("background");
  await app.setLifecycle("active");
  await app.waitUntil(() => logOf(app.texts()).endsWith("visible:false visible:true resume:foreground"));
  await app.setNetworkState({ kind: "none" });
  await app.setNetworkState({ kind: "cellular", expensive: true });
  await app.waitUntil(() => logOf(app.texts()).endsWith("resume:foreground retry_offline:network_change"));
  expect(logOf(app.texts())).toBe("visible:true opened visible:false visible:true resume:foreground retry_offline:network_change");
  // Cellular alone isn't data saving; Low Data Mode is.
  expect(app.texts()).toContain("DATA normal");
  await app.setNetworkState({ constrained: true });
  await app.waitFor("text:DATA saver");
});

test("the Mac: back in front dials offline hosts, a wake resumes them all", async () => {
  const app = await open("./AppStateProbe.tsx", { platform: "macos" });
  await app.waitUntil(() => logOf(app.texts()) === "visible:true opened");
  await app.setLifecycle("inactive");
  await app.setLifecycle("active");
  await app.wake();
  await app.waitUntil(() => logOf(app.texts()).endsWith("resume:system_resume"));
  expect(logOf(app.texts())).toBe("visible:true opened visible:false visible:true retry_offline:foreground resume:system_resume");
  // The desktop build never skips background reads.
  await app.setNetworkState({ constrained: true });
  expect(app.texts()).toContain("DATA normal");
});
