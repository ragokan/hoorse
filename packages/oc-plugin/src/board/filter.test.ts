import { expect, test } from "bun:test";
import { boardItem } from "./fixtures";
import { boardFacets, boardItemMatches, NO_ASSIGNEE, type BoardDraft } from "./shared";

const issue = boardItem({
  ref: "northwind/web#702",
  number: 702,
  repo: "northwind/web",
  title: "Checkout totals round twice",
  author: "Mira",
  assignees: ["octo", "Lena"],
  labels: ["Bug", "checkout"],
});
const draft: BoardDraft = { kind: "draft", title: "Plan the Q3 launch", updated: 1, assignees: [] };

test("an empty filter matches everything", () => {
  expect(boardItemMatches(issue, {})).toBe(true);
  expect(boardItemMatches(draft, { text: "  ", labels: [], assignees: [] })).toBe(true);
});

test("every word must match, case-insensitive, in the title, repository, #number, labels, author or assignees", () => {
  expect(boardItemMatches(issue, { text: "CHECKOUT twice" })).toBe(true);
  expect(boardItemMatches(issue, { text: "northwind/web" })).toBe(true);
  expect(boardItemMatches(issue, { text: "bug" })).toBe(true);
  expect(boardItemMatches(issue, { text: "mira" })).toBe(true);
  expect(boardItemMatches(issue, { text: "lena" })).toBe(true);
  expect(boardItemMatches(issue, { text: "70" })).toBe(true);
  expect(boardItemMatches(issue, { text: "checkout refund" })).toBe(false);
});

test("a #number word matches the number only", () => {
  expect(boardItemMatches(issue, { text: "#702" })).toBe(true);
  expect(boardItemMatches(issue, { text: "#70" })).toBe(false);
  expect(boardItemMatches(issue, { text: "#702 totals" })).toBe(true);
  expect(boardItemMatches(draft, { text: "#1" })).toBe(false);
});

test("labels and assignees match on any overlap, case-insensitive; @none matches no assignee", () => {
  expect(boardItemMatches(issue, { labels: ["bug", "docs"] })).toBe(true);
  expect(boardItemMatches(issue, { labels: ["docs"] })).toBe(false);
  expect(boardItemMatches(issue, { assignees: ["LENA"] })).toBe(true);
  expect(boardItemMatches(issue, { assignees: [NO_ASSIGNEE] })).toBe(false);
  expect(boardItemMatches(issue, { assignees: [NO_ASSIGNEE, "octo"] })).toBe(true);
  expect(boardItemMatches(boardItem({ assignees: [] }), { assignees: [NO_ASSIGNEE] })).toBe(true);
  expect(boardItemMatches(issue, { text: "checkout", labels: ["bug"], assignees: ["mira"] })).toBe(
    false,
  );
});

test("a draft has only its title and assignees", () => {
  expect(boardItemMatches(draft, { text: "launch" })).toBe(true);
  expect(boardItemMatches(draft, { labels: ["bug"] })).toBe(false);
  expect(boardItemMatches(draft, { assignees: [NO_ASSIGNEE] })).toBe(true);
  expect(boardItemMatches({ ...draft, assignees: ["octo"] }, { text: "octo" })).toBe(true);
});

test("facets count each value once per item, count descending then name; @none comes last", () => {
  const facets = boardFacets([
    issue,
    boardItem({ number: 2, labels: ["bug"], assignees: ["octo"] }),
    boardItem({ number: 3, labels: ["api", "Bug", "bug"], assignees: [] }),
    boardItem({ number: 4, labels: ["Docs"], assignees: ["zed"] }),
    draft,
  ]);
  expect(facets.labels).toEqual([
    { value: "Bug", count: 3 },
    { value: "api", count: 1 },
    { value: "checkout", count: 1 },
    { value: "Docs", count: 1 },
  ]);
  expect(facets.assignees).toEqual([
    { value: "octo", count: 2 },
    { value: "Lena", count: 1 },
    { value: "zed", count: 1 },
    { value: NO_ASSIGNEE, count: 2 },
  ]);
  expect(boardFacets([issue]).assignees.map((facet) => facet.value)).not.toContain(NO_ASSIGNEE);
});
