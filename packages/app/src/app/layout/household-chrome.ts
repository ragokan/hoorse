// The shell's chrome a household chat changes: a Trustme chat has no coding tools and its own composer wording.
// Hoorse and its beta keep the defaults. A Trustme build sets it at startup (src/trustme/index.ts) and its runtime sets
// it again when it registers, so the tests that register the runtime see the same chrome. Read it where it shows.
import { signal } from "nsh";

export interface HouseholdChrome {
  /**
   * False: no Open in Zed button, side panel or Side chats, no agent mode picker, no @file, $skill or /command completions,
   * no Ctrl E focus hint in the composer.
   */
  readonly codingTools: boolean;
  /** The composer's placeholder. */
  readonly composerPlaceholder: string;
}

/** Hoorse's chrome: the coding tools on, the composer's usual placeholder. */
export const CODING_CHROME: HouseholdChrome = { codingTools: true, composerPlaceholder: "Message, @files, $skills, /commands" };

export const householdChrome = signal<HouseholdChrome>(CODING_CHROME);
