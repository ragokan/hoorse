// Headless runs never reach the Mac's login keychain: the module's fake (hoorse-secure-store's
// src/fake.rs), installed before the app starts, keeps the values in memory, even for an app that
// plays macOS and so passes the app's `secureStoreFor` guard.
import { expect, open, test } from "nsh/test";

test("headless, the secure store answers from memory", async () => {
  const app = await open("./FakeStoreApp.tsx", { platform: "macos" });
  // This resolves only when the fake is installed, and nothing has been written yet: were it
  // missing, the test would stop here, before the press that writes.
  expect(await app.fake("hoorse-secure-store", "items")).toEqual({});
  await app.press("id:keep");
  await app.waitUntil(() => app.storage()["fake.done"] === "1");
  expect(app.storage()["fake.read"]).toBe("kept");
  expect(await app.fake("hoorse-secure-store", "items")).toEqual({ "hoorse-nsh.harness/fake": "kept" });
  app.dispose();
});
