import { expect, test } from "bun:test";
import { formatRef, parseRef, sameRef } from "./refs.js";

test("parses #123 only with a default repository", () => {
  expect(parseRef("#123")).toBeNull();
  expect(parseRef("#123", "acme/widget")).toEqual({ repo: "acme/widget", number: 123 });
  expect(parseRef("  #7  ", "Owner/Repo")).toEqual({ repo: "Owner/Repo", number: 7 });
});

test("parses owner/repo#123 and preserves case", () => {
  expect(parseRef("Owner/Repo#45")).toEqual({ repo: "Owner/Repo", number: 45 });
  expect(parseRef("owner/repo#0")).toBeNull();
  expect(parseRef("owner/repo#abc")).toBeNull();
  expect(parseRef("owner/repo#12a")).toBeNull();
  expect(parseRef("owner/repo#")).toBeNull();
  expect(parseRef("owner#12")).toBeNull();
  expect(parseRef("a/b/c#12")).toBeNull();
  expect(parseRef("/repo#1")).toBeNull();
  expect(parseRef("owner/#1")).toBeNull();
});

test("parses github.com issue and pull URLs in every accepted form", () => {
  const expected = { repo: "Owner/Repo", number: 123 };
  for (const input of [
    "https://github.com/Owner/Repo/issues/123",
    "https://github.com/Owner/Repo/pull/123",
    "http://github.com/Owner/Repo/pull/123",
    "github.com/Owner/Repo/issues/123",
    "github.com/Owner/Repo/pull/123/",
    "https://github.com/Owner/Repo/issues/123?foo=bar",
    "https://github.com/Owner/Repo/pull/123#discussion_r1",
    "https://github.com/Owner/Repo/pull/123/?x=1#y",
    "https://www.github.com/Owner/Repo/pull/123",
    "HTTPS://GITHUB.COM/Owner/Repo/pull/123",
  ]) {
    expect(parseRef(input)).toEqual(expected);
  }
});

test("rejects junk and non-github URLs", () => {
  for (const input of [
    "",
    "   ",
    "hello",
    "#",
    "#-1",
    "owner/repo",
    "owner/repo#",
    "owner/repo#1#2",
    "https://gitlab.com/owner/repo/issues/1",
    "https://github.com/owner/repo/issues",
    "https://github.com/owner/repo/issues/123/files",
    "https://github.com/owner/repo/commit/abc",
    "https://github.com/owner/repo",
    "https://user:pass@github.com/owner/repo/issues/1",
    "ftp://github.com/owner/repo/issues/1",
    "not a ref",
    "owner/repo#123 extra",
    "https://github.com/owner/repo/issues/0",
    "https://github.com/owner/repo/issues/123abc",
    "owner/../issues#1",
    "git@github.com:owner/repo.git",
  ]) {
    expect(parseRef(input)).toBeNull();
  }
});

test("formats and compares refs case-insensitively", () => {
  expect(formatRef("acme/widget", 9)).toBe("acme/widget#9");
  expect(sameRef("Acme/Widget#9", "acme/widget#9")).toBe(true);
  expect(sameRef("acme/widget#9", "acme/widget#10")).toBe(false);
});
