// Dev entry for prompt-jump.screens.test's 65 % rest reachability: the prompt picker with 20 rows in a 390 x 844
// compact window (every row fits the mounted window, so the list scrolls to its last row and its bottom pad).
import { mountPromptJump } from "./prompt-jump-page";

mountPromptJump(20, { width: 390, height: 844 });
