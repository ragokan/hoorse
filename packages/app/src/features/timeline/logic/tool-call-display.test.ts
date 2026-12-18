// A generated picture's row (generated_media): Hoorse names the saved file; a household build (Trustme: no coding tools)
// names what was drawn and never the file, as its agents show the picture itself (show_image).
import { describe, expect, test } from "nsh/test";
import { CODING_CHROME, householdChrome } from "../../../app/layout/household-chrome";
import { buildToolCallDisplayModel, type ToolCallDisplayInput } from "./tool-call-display";

const FOLDER = "/Users/alex/agents/garden";
const saved = (prompt?: string): ToolCallDisplayInput => ({
  name: "generate_image",
  status: "completed",
  error: undefined,
  cwd: FOLDER,
  detail: { type: "generated_media", media: "image", phase: "saved", paths: [`${FOLDER}/images/daisy.png`], ...(prompt ? { prompt } : {}) },
});

describe("a generated picture's row", () => {
  test("Hoorse names the saved file", () => {
    expect(buildToolCallDisplayModel(saved("A daisy"))).toEqual({ displayName: "Saved image", summary: "images/daisy.png" });
  });

  test("a household build names what was drawn, never the file", () => {
    householdChrome.set({ codingTools: false, composerPlaceholder: "Message…" });
    try {
      expect(buildToolCallDisplayModel(saved("A daisy"))).toEqual({ displayName: "Saved image", summary: "A daisy" });
      // A finished background job's row has no prompt: the name alone.
      expect(buildToolCallDisplayModel(saved())).toEqual({ displayName: "Saved image" });
    } finally {
      householdChrome.set(CODING_CHROME);
    }
  });
});