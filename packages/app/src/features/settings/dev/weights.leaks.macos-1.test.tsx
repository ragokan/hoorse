// The Font weight leak check (weights-leaks-kit.ts) on macOS, one half of the sweep's screens.
//   nsh test src/features/settings/dev/weights.leaks.macos-1.test.tsx
import { leakTest } from "./weights-leaks-kit";

leakTest("macos", 0, 2);
