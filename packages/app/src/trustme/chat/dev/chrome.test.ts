// The household chrome: Hoorse keeps the coding affordances and its placeholder; Trustme's chrome turns them off.
import { describe, expect, test } from "nsh/test";
import { CODING_CHROME, householdChrome } from "../../../app/layout/household-chrome";
import { fileActions } from "../../../features/files/components/file-actions-menu";
import { activeTrigger } from "../../../features/composer/logic/autocomplete";
import { messagePlaceholder } from "../../../features/composer/logic/labels";
import { buildToolCallDisplayModel } from "../../../features/timeline/logic/tool-call-display";
import { TRUSTME_CHROME } from "../../chrome";

describe("household chrome", () => {
  test("a folder's file menu: Open in Zed for Hoorse, none in Trustme's chats", () => {
    const input = { fileKind: "directory" as const, onOpenInZed: () => undefined };
    householdChrome.set(CODING_CHROME);
    expect(fileActions(input).map((action) => action.key)).toContain("open-in-zed");
    householdChrome.set(TRUSTME_CHROME);
    try {
      expect(fileActions(input).map((action) => action.key)).not.toContain("open-in-zed");
    } finally {
      householdChrome.set(CODING_CHROME);
    }
  });

  test("Hoorse's chrome: the @, / and $ lists and the usual placeholder", () => {
    householdChrome.set(CODING_CHROME);
    expect(activeTrigger("@", 1)?.kind).toBe("file");
    expect(activeTrigger("/", 1)?.kind).toBe("command");
    expect(messagePlaceholder("local", undefined)).toBe("Message, @files, $skills, /commands");
  });

  test("a tool call's row: its name for Hoorse, a sentence in Trustme's chats", () => {
    const row = () => buildToolCallDisplayModel({ name: "gmail_read_thread", status: "completed", error: null, detail: { type: "unknown", input: null, output: null } });
    householdChrome.set(CODING_CHROME);
    const coding = row().displayName;
    householdChrome.set(TRUSTME_CHROME);
    try {
      expect(row()).toEqual({ displayName: "Read an email" });
      expect(coding).not.toBe("Read an email");
    } finally {
      householdChrome.set(CODING_CHROME);
    }
  });

  test("Trustme's chrome: no coding completions, and Message…", () => {
    householdChrome.set(TRUSTME_CHROME);
    try {
      expect(activeTrigger("@", 1)).toBeNull();
      expect(activeTrigger("/", 1)).toBeNull();
      expect(activeTrigger("$", 1)).toBeNull();
      expect(messagePlaceholder("local", undefined)).toBe("Message…");
    } finally {
      householdChrome.set(CODING_CHROME);
    }
  });
});
