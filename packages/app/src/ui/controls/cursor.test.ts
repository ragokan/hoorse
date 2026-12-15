import { expect, test } from "nsh/test";
import { cursorClass, pressCursor } from "./cursor";

test("pressCursor: the default arrow for a generic pressable, the hand only when opted in, nothing while disabled", () => {
  expect(pressCursor(false, { shows: true })).toBe("");
  expect(pressCursor(undefined, { shows: true })).toBe("");
  expect(pressCursor(null, { shows: true })).toBe("");
  expect(pressCursor(true, { shows: true })).toBe("");
  // Inline links in text and the composer's Send/Stop: the hand while enabled, nothing while disabled.
  expect(pressCursor(false, { hand: true, shows: true })).toBe("cursor-pointer");
  expect(pressCursor(undefined, { hand: true, shows: true })).toBe("cursor-pointer");
  expect(pressCursor(null, { hand: true, shows: true })).toBe("cursor-pointer");
  expect(pressCursor(true, { hand: true, shows: true })).toBe("");
});

test("no cursor on the iPad and Android, where React Native sets none", () => {
  expect(pressCursor(false, { hand: true, shows: false })).toBe("");
  expect(cursorClass("pointer", false)).toBe("");
  expect(cursorClass("grab", false)).toBe("");
});

test("cursorClass names the cursors the source sets", () => {
  expect(cursorClass("pointer", true)).toBe("cursor-pointer");
  expect(cursorClass("grab", true)).toBe("cursor-grab");
  expect(cursorClass("grabbing", true)).toBe("cursor-grabbing");
  expect(cursorClass(null, true)).toBe("");
});
