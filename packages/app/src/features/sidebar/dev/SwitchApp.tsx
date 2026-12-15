// Dev entry for the phone's chat switching ("instant switch"; switch.test.tsx): the whole app on the
// fixture core as a phone runs it, with kept chat pages and the idle preload (core.ts `preload`). Every host
// read takes 400 ms, so a switch that waits for the host shows "Loading conversation", and every read of a kept
// page 300 ms: longer than a headless tap takes, so a page read only at the switch shows after the screen's
// first frame, as on a phone, where its storage answers after the frame.
//   nsh test -j 1 src/features/sidebar/dev/switch.test.tsx
import { mount } from "nsh";
import { HoorseApp } from "../../../app";
import { memoryTailStorage } from "../../../core";
import { withExtFixtures } from "../../../core/ext/fixtures";
import { createFixtureCore } from "../../../core/fixtures";
import { registerFeatures } from "../..";

export const READ_MS = 400;
export const STORAGE_MS = 300;

const storage = memoryTailStorage();
const getItem = storage.getItem;
storage.getItem = (key) => new Promise((resolve) => setTimeout(() => resolve(getItem(key)), STORAGE_MS));
const core = createFixtureCore({ offlineHost: false, latencyMs: READ_MS, tails: storage });
withExtFixtures(core);
registerFeatures(core);
for (const host of core.hosts()) host.startPreload();

mount(() => <HoorseApp core={core} />);