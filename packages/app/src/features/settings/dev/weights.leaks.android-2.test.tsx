// The Font weight leak check (weights-leaks-kit.ts) on Android, the other half of the sweep's screens.
//   nsh test src/features/settings/dev/weights.leaks.android-2.test.tsx
import { leakTest } from "./weights-leaks-kit";

leakTest("android", 1, 2);
