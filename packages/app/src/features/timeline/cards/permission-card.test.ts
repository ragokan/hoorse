import { expect, test } from "nsh/test";
import { toHumanReadablePermissionTitle } from "./permission-card";

test("a permission the app names reads as its title; any other reads as its words, capitalised", () => {
  const title = toHumanReadablePermissionTitle;
  expect(["external_directory", "shell", "read", "write", "edit", "patch", "opencode_api"].map(title)).toEqual([
    "Access external directory",
    "Run shell command",
    "Read files",
    "Write files",
    "Edit files",
    "Edit files",
    "Use the OpenCode API",
  ]);
  expect(title("webfetch")).toBe("Webfetch");
  expect(title("web_search")).toBe("Web Search");
  expect(title("mcp.github-search tool")).toBe("Mcp Github Search Tool");
  expect(title("lowerCamel")).toBe("LowerCamel");
});

test("a permission with no words in its name is a plain request", () => {
  expect(toHumanReadablePermissionTitle("")).toBe("Permission request");
  expect(toHumanReadablePermissionTitle("_ - .")).toBe("Permission request");
});
