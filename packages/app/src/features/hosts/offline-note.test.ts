// When a connecting host's note may show (offline-note.tsx): at once for any other status, after the delay for a
// connecting one, counted from the last change of the status.
//   nsh test src/features/hosts/offline-note.test.ts
import { effect, signal } from "nsh";
import { expect, test } from "nsh/test";
import type { ConnectionStatus } from "../../core";
import { noteSettled } from "./offline-note";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

test("a connecting host's note waits for the delay from the change, and settles at once otherwise", async () => {
  const status = signal<ConnectionStatus>("idle");
  const settled = noteSettled(status, 50);
  const seen: boolean[] = [];
  effect(() => void seen.push(settled()));
  expect(settled()).toBe(false);
  // Connecting starts the wait over from there.
  await sleep(25);
  status.set("connecting");
  await sleep(25);
  expect(settled()).toBe(false);
  await sleep(30);
  expect(settled()).toBe(true);
  // Any other status settles at once, and a later connecting one waits again.
  status.set("offline");
  expect(settled()).toBe(true);
  status.set("connecting");
  expect(settled()).toBe(false);
  await sleep(70);
  expect(settled()).toBe(true);
  expect(seen).toEqual([false, true, false, true]);
});
