// The Font weight leak check (weights-leaks-kit.ts) on macOS, the other half of the sweep's screens.
//   nsh test src/features/settings/dev/weights.leaks.macos-2.test.tsx
import { leakTest } from "./weights-leaks-kit";

leakTest("macos", 1, 2);
