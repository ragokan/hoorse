import { expect, test } from "bun:test";
import { BOARD, boardOwnerAllowed, boardOwnerQualifier } from "./shared";

test("with no owners set every repository is allowed, and a draft always is", () => {
  for (const owners of [undefined, []]) {
    expect(boardOwnerAllowed(owners, "northwind/web")).toBe(true);
    expect(boardOwnerAllowed(owners, "harbor/api")).toBe(true);
    expect(boardOwnerAllowed(owners, null)).toBe(true);
    expect(boardOwnerQualifier(owners)).toBe("");
  }
  expect(boardOwnerAllowed(["northwind"], null)).toBe(true);
  expect(boardOwnerAllowed(["northwind"], undefined)).toBe(true);
});

test("a repository is allowed when its owner, before the slash and whatever the case, is listed", () => {
  const owners = ["northwind", "aurora"];
  expect(boardOwnerAllowed(owners, "northwind/web")).toBe(true);
  expect(boardOwnerAllowed(owners, "Northwind/Web")).toBe(true);
  expect(boardOwnerAllowed(owners, "aurora/api")).toBe(true);
  expect(boardOwnerAllowed(owners, "harbor/api")).toBe(false);
  // Only the owner counts: a repository named like one.
  expect(boardOwnerAllowed(owners, "harbor/northwind")).toBe(false);
  // A project reads the same way: `owner/projects/N`.
  expect(boardOwnerAllowed(owners, "northwind/projects/3")).toBe(true);
  expect(boardOwnerAllowed(owners, "harbor/projects/3")).toBe(false);
});

test("the qualifier is a user: for each owner, in order, with a space before each", () => {
  expect(boardOwnerQualifier(["northwind"])).toBe(" user:northwind");
  expect(boardOwnerQualifier(["northwind", "harbor"])).toBe(" user:northwind user:harbor");
});

test("at most ten owners", () => {
  expect(BOARD.ownersMax).toBe(10);
});
