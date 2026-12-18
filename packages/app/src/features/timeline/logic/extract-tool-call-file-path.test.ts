// Which file a tool call's row opens: the one a read, write or one-file edit names, a single generated file, and the file a
// plain "cat file" style shell command shows.
//   nsh test src/features/timeline/logic/extract-tool-call-file-path.test.ts
import { describe, expect, test } from "nsh/test";
import type { ToolCallDetail } from "../../../core/index";
import { extractToolCallFilePath } from "./extract-tool-call-file-path";

const shell = (command: string): ToolCallDetail => ({ type: "shell", command });
const opens = (command: string) => extractToolCallFilePath(shell(command));

describe("the file a tool call opens", () => {
  test("a read, a write and a one-file edit open the file they name; no file or no detail opens nothing", () => {
    expect(extractToolCallFilePath(undefined)).toBeNull();
    expect(extractToolCallFilePath({ type: "read", filePath: "src/a.ts" })).toBe("src/a.ts");
    expect(extractToolCallFilePath({ type: "write", filePath: "src/b.ts" })).toBe("src/b.ts");
    expect(extractToolCallFilePath({ type: "edit", filePath: "src/c.ts" })).toBe("src/c.ts");
    expect(extractToolCallFilePath({ type: "edit", filePath: "src/c.ts", filePaths: ["src/c.ts"] })).toBe("src/c.ts");
    expect(extractToolCallFilePath({ type: "read", filePath: "" })).toBeNull();
    expect(extractToolCallFilePath({ type: "search", query: "x" })).toBeNull();
  });

  test("an edit of several files and a generation of several files open nothing", () => {
    expect(extractToolCallFilePath({ type: "edit", filePath: "src/c.ts", filePaths: ["src/c.ts", "src/d.ts"] })).toBeNull();
    expect(extractToolCallFilePath({ type: "generated_media", media: "image", phase: "saved", paths: ["out/one.png"] })).toBe("out/one.png");
    expect(extractToolCallFilePath({ type: "generated_media", media: "image", phase: "saved", paths: ["out/one.png", "out/two.png"] })).toBeNull();
    expect(extractToolCallFilePath({ type: "generated_media", media: "image", phase: "queued", paths: [] })).toBeNull();
  });

  test("a shell command that only shows one file opens that file, with or without option flags", () => {
    expect(opens("cat src/a.ts")).toBe("src/a.ts");
    expect(opens("  tail   src/a.ts  ")).toBe("src/a.ts");
    expect(opens("head -n5 src/a.ts")).toBe("src/a.ts");
    expect(opens("head -n 5 src/a.ts")).toBe("src/a.ts");
    expect(opens("tail -f -n 20 src/a.ts")).toBe("src/a.ts");
    expect(opens("sha256sum dist/app.zip")).toBe("dist/app.zip");
  });

  test("a command that does anything else, or names more than one file, opens nothing", () => {
    expect(opens("")).toBeNull();
    expect(opens("cat")).toBeNull();
    expect(opens("ls src/a.ts")).toBeNull();
    expect(opens("cat src/a.ts src/b.ts")).toBeNull();
    expect(opens("cat -n")).toBeNull();
    expect(opens("head -n 5 src/a.ts src/b.ts")).toBeNull();
    // One file with a shell operator in it is not a plain file name: a pipe, a redirect, a variable, a substitution.
    for (const operator of ["|", ">", "<", "&", ";", "`", "$", "(", ")"]) expect(opens(`cat a${operator}b.ts`)).toBeNull();
    expect(opens("cat a.ts | wc -l")).toBeNull();
    expect(opens("cat $HOME/.zshrc")).toBeNull();
  });
});
