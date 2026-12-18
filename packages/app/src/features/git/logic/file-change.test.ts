// fileChangeLabel and fileChangeLetter (shared.ts): each change kind's word and letter.
import { expect, test } from "nsh/test";
import type { GitFileChangeKind } from "@hoorse/protocol/git";
import { fileChangeLabel, fileChangeLetter } from "../shared";

test("each change kind has its word and letter; a kind the app doesn't know has neither", () => {
  const kinds: GitFileChangeKind[] = ["added", "modified", "deleted", "renamed", "copied", "typechange", "unmerged", "untracked"];
  expect(kinds.map((kind) => [fileChangeLabel(kind), fileChangeLetter(kind)])).toEqual([
    ["Added", "A"],
    ["Modified", "M"],
    ["Deleted", "D"],
    ["Renamed", "R"],
    ["Copied", "C"],
    ["Type changed", "T"],
    ["Unmerged", "U"],
    ["Untracked", "?"],
  ]);
  const unknown = "ignored" as GitFileChangeKind;
  expect([fileChangeLabel(unknown), fileChangeLetter(unknown)]).toEqual([undefined, undefined]);
});
