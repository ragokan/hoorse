// Modal overlays own every key (docs/keyboard-shortcuts.md, Overlay ownership): while a ui
// Dialog or the lightbox is open, shell shortcuts such as mod+b stand down behind it.
//   nsh test src/app/modal-dialog.test.tsx
import { expect, open, test } from "nsh/test";

const ENTRY = "./testing/modal-dialog-app.tsx";
const WINDOW = { platform: "macos" as const, width: 1200, height: 800 };

const state = (app: { texts(): string[] }) => app.texts().find((t) => t.startsWith("modal:")) ?? "";

test("an open Dialog blocks shell shortcuts until it closes", async () => {
  using app = await open(ENTRY, WINDOW);
  await app.waitFor("id:modal-state");
  expect(state(app)).toContain("modal:false mod-b-allowed:true");
  await app.press("id:open-dialog");
  await app.waitUntil(() => state(app).includes("modal:true"));
  expect(state(app)).toContain("mod-b-allowed:false");
  await app.keyboard.press("escape");
  await app.waitUntil(() => state(app).includes("modal:false"));
  expect(state(app)).toContain("mod-b-allowed:true");
});

test("the open lightbox blocks shell shortcuts", async () => {
  using app = await open(ENTRY, WINDOW);
  await app.waitFor("id:modal-state");
  await app.press("id:open-lightbox");
  await app.waitUntil(() => state(app).includes("modal:true"));
  expect(state(app)).toContain("mod-b-allowed:false");
});

test("the mounted confirmation host answers no when navigation leaves the request's page", async () => {
  using app = await open(ENTRY, WINDOW);
  await app.press("id:ask-confirmation");
  await app.waitFor("id:confirm-dialog");
  expect(app.texts()).toContain("answer:null");
  await app.host.send("dev.modal.leave-page", null);
  await app.waitFor("text:answer:false");
  await app.waitFor("id:confirm-dialog", { state: "gone" });
});

test("queued confirmations show one at a time, in the order they were asked", async () => {
  using app = await open(ENTRY, WINDOW);
  await app.waitFor("id:modal-state");
  await app.host.send("dev.modal.ask-two", null);
  await app.waitFor("text:First question");
  expect(app.texts()).not.toContain("Second question");
  await app.press("id:confirm-dialog-confirm");
  await app.waitFor("text:Second question");
  expect(app.texts()).not.toContain("First question");
});
