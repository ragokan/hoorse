// The Font weight leak check (weights-leaks-kit.ts) on Android, one half of the sweep's screens.
//   nsh test src/features/settings/dev/weights.leaks.android-1.test.tsx
import { leakTest } from "./weights-leaks-kit";

leakTest("android", 0, 2);
