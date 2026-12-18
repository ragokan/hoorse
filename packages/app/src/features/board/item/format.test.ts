// The item page's display helpers: the checks list's order and fold, the review line, dates and who has the item.
//   nsh test src/features/board/item/format.test.ts
import { describe, expect, test } from "nsh/test";
import type { BoardCheck } from "@hoorse/protocol/board";
import { checkRows, checksNote, diffWords, duration, initial, newestNeed, prExcerpt, reviewLine, shortDate, stateWord, thousands, whoLine, CHECKS_SHOWN } from "./format";

const run = (name: string, state: BoardCheck["state"]): BoardCheck => ({ name, state });
const passes = (count: number) => Array.from({ length: count }, (_, index) => run(`pass ${index}`, "pass"));

describe("checkRows", () => {
  test("failing first, then pending, passed and skipped, each in its own order", () => {
    const rows = checkRows([run("a", "pass"), run("b", "skipped"), run("c", "fail"), run("d", "pending"), run("e", "pass")]).rows;
    expect(rows.map((row) => row.name)).toEqual(["c", "d", "a", "e", "b"]);
  });

  test("passes fold after the first few rows, and the fold says passed", () => {
    const result = checkRows([run("red", "fail"), ...passes(14)]);
    expect(result.rows).toHaveLength(CHECKS_SHOWN);
    expect(result.rows[0]!.name).toBe("red");
    expect(result.folded).toBe(15 - CHECKS_SHOWN);
    expect(result.foldedPassed).toBe(true);
  });

  test("a compact list shows only what needs a look and folds every pass", () => {
    const result = checkRows([run("red", "fail"), run("slow", "pending"), ...passes(5)], false, 0);
    expect(result.rows.map((row) => row.name)).toEqual(["red", "slow"]);
    expect(result.folded).toBe(5);
    expect(result.foldedPassed).toBe(true);
  });

  test("every failing check shows whatever the limit, and unfolding shows all", () => {
    const reds = Array.from({ length: 9 }, (_, index) => run(`red ${index}`, "fail"));
    expect(checkRows([...reds, ...passes(3)]).rows).toHaveLength(9);
    expect(checkRows([...reds, ...passes(3)]).folded).toBe(3);
    expect(checkRows([...reds, ...passes(3)], true).folded).toBe(0);
  });

  test("a fold of something other than passes does not claim they passed", () => {
    const result = checkRows([...Array.from({ length: 8 }, (_, index) => run(`slow ${index}`, "pending"))], false, 0);
    expect(result.folded).toBe(0);
    expect(checkRows([run("x", "pass"), ...passes(2)], false, 0).foldedPassed).toBe(true);
  });
});

test("the checks note counts skipped checks as passed, and is null without checks", () => {
  expect(checksNote([run("a", "pass"), run("b", "skipped"), run("c", "fail"), run("d", "pending")])).toBe("2 of 4 passed");
  expect(checksNote([])).toBeNull();
});

test("a check's time reads as seconds or minutes and seconds", () => {
  expect(duration(42)).toBe("42s");
  expect(duration(180)).toBe("3m 0s");
  expect(duration(397.4)).toBe("6m 37s");
});

describe("reviewLine", () => {
  test("the state, who has the next move, what reviewers did and the unresolved threads", () => {
    expect(
      reviewLine(
        { review: "required", requested: ["sam", "northwind/core-team"], unresolved: 2 },
        [
          { author: "Copilot", bot: true, state: "commented", submitted: 1 },
          { author: "old", bot: false, state: "dismissed", submitted: 1 },
        ],
      ),
    ).toBe("Review required · requested from sam, northwind/core-team · Copilot commented · 2 unresolved");
  });

  test("a pull request nobody reviewed reads Not requested", () => {
    expect(reviewLine({})).toBe("Not requested");
    expect(reviewLine({ review: "approved" }, [{ author: "omernury", bot: false, state: "approved", submitted: 1 }])).toBe("Approved · omernury approved");
  });
});

test("short dates carry the year only when it is another year", () => {
  const now = new Date(2026, 11, 17, 12).getTime();
  expect(shortDate(new Date(2026, 11, 16, 9).getTime(), now)).toBe("16 Dec");
  expect(shortDate(new Date(2025, 0, 5, 9).getTime(), now)).toBe("5 Jan 2025");
});

test("small helpers: initials, state words, thousands, the newest need", () => {
  expect(initial("omernury")).toBe("O");
  expect(initial("  ")).toBe("?");
  expect(stateWord("merged")).toBe("Merged");
  expect(thousands(2320)).toBe("2,320");
  expect(thousands(999)).toBe("999");
  const need = (id: string, created: number) => ({ id, title: id, messageID: "m", callID: "c", created });
  expect(newestNeed([need("old", 1), need("new", 9), need("mid", 5)])?.id).toBe("new");
  expect(newestNeed([])).toBeUndefined();
});

describe("whoLine", () => {
  test("assigned to you, to someone else with the rest counted, or who opened it", () => {
    expect(whoLine({ kind: "issue", assignees: ["Ragokan"], author: "omernury" }, "ragokan")).toEqual({ who: "ragokan", text: "assigned to you" });
    expect(whoLine({ kind: "issue", assignees: ["omernury", "ragokan"], author: "x" }, null)).toEqual({ who: "omernury", text: "assigned to omernury +1" });
    expect(whoLine({ kind: "issue", assignees: [], author: "omernury" }, "ragokan")).toEqual({ who: "omernury", text: "opened by omernury" });
    expect(whoLine({ kind: "pr", assignees: [], author: "omernury" }, "ragokan")).toEqual({ who: "omernury", text: "by omernury" });
    expect(whoLine({ kind: "pr", assignees: [] }, null)).toBeNull();
  });
});

test("the diff counts carry thousands separators", () => {
  expect(diffWords({ added: 1840, removed: 1792 })).toEqual({ added: "+1,840", removed: "−1,792" });
  expect(diffWords({ added: 12 })).toEqual({ added: "+12", removed: "−0" });
  expect(diffWords({})).toBeNull();
});

test("From the PR: the description's first paragraph that isn't a heading, image or list, up to 280 characters", () => {
  expect(prExcerpt("## What\n\n![shot](https://x/y.png)\n\n- one\n- two\n\nMoves the product into apps/web.\nKeeps the deploy.\n\nCloses #691")).toBe(
    "Moves the product into apps/web.\nKeeps the deploy.",
  );
  expect(prExcerpt("")).toBeNull();
  expect(prExcerpt("# Only a heading\n\n1. a list")).toBeNull();
  const long = prExcerpt("word ".repeat(100))!;
  expect(Array.from(long).length <= 280).toBe(true);
  expect(long.endsWith("…")).toBe(true);
});
