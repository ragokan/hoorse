// Trustme's household chrome (app/layout/household-chrome.ts): no coding tools, and steps in plain words. index.ts sets it at
// startup; the runtime sets it again when it registers, with the agent's name in the message field.
import type { HouseholdChrome } from "../app/layout/household-chrome";
import { stepsLabel, stepWords } from "./requests/words";

export const TRUSTME_CHROME: HouseholdChrome = { codingTools: false, composerPlaceholder: () => "Message…", stepWords, stepsLabel };
