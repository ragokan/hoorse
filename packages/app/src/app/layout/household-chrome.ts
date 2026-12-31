// The shell's chrome a household chat changes: a Trustme chat has no coding tools and its own composer wording.
// Hoorse and its beta keep the defaults. A Trustme build sets it at startup (src/trustme/index.ts) and its runtime sets
// it again when it registers, so the tests that register the runtime see the same chrome. Read it where it shows.
import { signal } from "nsh";
import type { HostStore } from "../../core";
import type { OverviewSummary } from "../../features/timeline/logic/overview-model";
import type { ToolCallStatus } from "../../features/timeline/logic/stream-types";

export interface HouseholdChrome {
  /**
   * False: no Open in Zed button, side panel, Side chats or Work card, no agent mode picker, no @file, $skill or /command
   * completions, no Ctrl E focus hint. The composer is one row, attach, the field and Send or Stop, with no pickers, meter or
   * pills, and the chat's requests show in the dock above it (ComposerDockSlot) instead of the transcript.
   */
  readonly codingTools: boolean;
  /** The composer's placeholder in a folder's chats. */
  composerPlaceholder(hostId: string, directory: string | undefined): string;
  /** A tool step as a sentence, in place of the tool's name and detail; undefined keeps the shared wording. */
  stepWords?(name: string, status: ToolCallStatus): string | undefined;
  /** A chat has come back from the archive, before anyone writes in it. */
  chatRestored?(host: HostStore, sessionId: string): Promise<void>;
  /** The line of a folded stretch of steps. */
  stepsLabel?(summary: OverviewSummary): string;
}

/** Hoorse's chrome: the coding tools on, the composer's usual placeholder. */
export const CODING_CHROME: HouseholdChrome = { codingTools: true, composerPlaceholder: () => "Message, @files, $skills, /commands" };

export const householdChrome = signal<HouseholdChrome>(CODING_CHROME);
