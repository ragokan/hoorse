// Trustme's household chrome (app/layout/household-chrome.ts): no coding tools, and the composer's "Message…".
// index.ts sets it at startup and the runtime sets it when it registers.
import type { HouseholdChrome } from "../app/layout/household-chrome";

export const TRUSTME_CHROME: HouseholdChrome = { codingTools: false, composerPlaceholder: "Message…" };
