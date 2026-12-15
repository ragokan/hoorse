// Merged in the 0.9.1 test shrink (app-features-a): each former file keeps its tests under its own describe.
// Run: nsh test src/features/files/logic/logic.test.ts
import { describe, expect, test } from "nsh/test";
import { codeFenceLanguage, fencedCode } from "./code-fence";
import { codePageForLine, splitCodePages, WHOLE_FILE_LIMITS } from "./code-pages";
import type { HostStore } from "../../../core";
import { hostFileSession } from "../state/file-session";
import { FileHandle, type FileContents } from "./file-handle";
import { releaseFilterKeyboard } from "./filter-keyboard";
import { MAX_FRONT_MATTER_LENGTH, parseMarkdownPreviewDocument } from "./markdown-document";
import { imageMimeType, isLocalImageSource } from "./markdown-images";
import { buildAbsoluteExplorerPath, resolveExplorerActionPaths } from "./paths";
import { flattenExplorerTree, type ExplorerDirectory, type ExplorerEntry } from "./tree";

describe("code-fence.test", () => {
  describe("codeFenceLanguage", () => {
    test("names the web grammar by extension, or by an extensionless file's name", () => {
      expect(codeFenceLanguage("src/app/index.TS", "web")).toBe("ts");
      expect(codeFenceLanguage("C:\\repo\\main.rs", "web")).toBe("rs");
      expect(codeFenceLanguage("docker/Dockerfile", "web")).toBe("dockerfile");
      expect(codeFenceLanguage(".gitignore", "web")).toBe(".gitignore");
      expect(codeFenceLanguage("my file", "web")).toBe("myfile");
      // The web code block resolves the extension itself: no renaming.
      expect(codeFenceLanguage("lib/index.mjs", "web")).toBe("mjs");
    });

    test("names the native engine's languages and leaves the rest plain", () => {
      expect(codeFenceLanguage("index.ts", "native")).toBe("typescript");
      expect(codeFenceLanguage("view.tsx", "native")).toBe("tsx");
      expect(codeFenceLanguage("README.md", "native")).toBe("markdown");
      expect(codeFenceLanguage("Program.cs", "native")).toBe("c-sharp");
      expect(codeFenceLanguage("main.zig", "native")).toBe("");
      expect(codeFenceLanguage("Dockerfile", "native")).toBe("");
    });

    test("native: an extension the engine knows by another name is renamed, the path's case and folders do not matter", () => {
      const renamed: Record<string, string> = {
        "lib/index.mjs": "javascript",
        "config.CJS": "javascript",
        "src/types.mts": "typescript",
        "src/types.cts": "typescript",
        "docs/index.htm": "html",
        "include/api.h": "c",
        "include/api.hpp": "cpp",
        "include/api.hh": "cpp",
        "C:\\repo\\main.rs": "rust",
        "deploy.zsh": "bash",
      };
      for (const [path, fence] of Object.entries(renamed)) expect(codeFenceLanguage(path, "native")).toBe(fence);
      // A dotfile has no extension: .bashrc is plain.
      expect(codeFenceLanguage(".bashrc", "native")).toBe("");
    });

    test("native: every extension it renames names a fence for the file preview's Markdown block", () => {
      const paths = ["a.json", "a.html", "a.htm", "a.css", "a.md", "a.markdown", "a.yaml", "a.yml", "a.go", "a.java", "a.js", "a.mjs", "a.cjs", "a.jsx", "a.py", "a.c", "a.h", "a.rs", "a.sh", "a.bash", "a.zsh", "a.ts", "a.mts", "a.cts", "a.tsx", "a.cpp", "a.cc", "a.cxx", "a.hpp", "a.hh", "a.swift", "a.php", "a.rb", "Program.cs"];
      for (const path of paths) {
        expect(codeFenceLanguage(path, "native") === "" ? "plain" : "fenced").toBe("fenced");
      }
    });
  });

  describe("fencedCode", () => {
    test("fences code so a backtick run inside cannot close it", () => {
      expect(fencedCode("const a = 1;", "ts")).toBe("```ts\nconst a = 1;\n```");
      expect(fencedCode("```md\n# Title\n```", "md")).toBe("````md\n```md\n# Title\n```\n````");
      // A plain file has no info string.
      expect(fencedCode("x", "")).toBe("```\nx\n```");
    });
  });
});

describe("code-pages.test", () => {
  const text = (lines: number) => Array.from({ length: lines }, (_, index) => `line ${index + 1}`).join("\n");
  const pageText = (source: string, limits?: { maxLines: number; maxChars: number }) =>
    splitCodePages(source, limits).map((page) => source.slice(page.start, page.end));

  describe("WHOLE_FILE_LIMITS", () => {
    test("the whole text is one page; a trailing newline's empty line is a line", () => {
      expect(splitCodePages("a\nb", WHOLE_FILE_LIMITS)).toEqual([{ start: 0, end: 3, firstLine: 1, lastLine: 2 }]);
      expect(splitCodePages("a\nb\n", WHOLE_FILE_LIMITS)).toEqual([{ start: 0, end: 4, firstLine: 1, lastLine: 3 }]);
      expect(splitCodePages("", WHOLE_FILE_LIMITS)).toEqual([{ start: 0, end: 0, firstLine: 1, lastLine: 1 }]);
    });

    test("a file of 20,000 lines is one page, where the phone pages it every 1,000", () => {
      const source = text(20_000);
      expect(splitCodePages(source, WHOLE_FILE_LIMITS)).toEqual([{ start: 0, end: source.length, firstLine: 1, lastLine: 20_000 }]);
      expect(splitCodePages(source)).toHaveLength(20);
    });
  });

  describe("splitCodePages", () => {
    test("ends a page after its line limit without losing or repeating a line", () => {
      const source = text(7);
      const pages = splitCodePages(source, { maxLines: 3, maxChars: 1_000 });
      expect(pages.map(({ firstLine, lastLine }) => [firstLine, lastLine])).toEqual([
        [1, 3],
        [4, 6],
        [7, 7],
      ]);
      expect(pageText(source, { maxLines: 3, maxChars: 1_000 }).join("\n")).toBe(source);
    });

    test("pages every 1,000 lines by default", () => {
      const pages = splitCodePages(text(2_500));
      expect(pages.map(({ firstLine, lastLine }) => [firstLine, lastLine])).toEqual([
        [1, 1_000],
        [1_001, 2_000],
        [2_001, 2_500],
      ]);
    });

    test("ends a page before the line that would pass its character budget", () => {
      const source = ["aaaa", "bbbb", "cccc"].join("\n");
      expect(pageText(source, { maxLines: 100, maxChars: 10 })).toEqual(["aaaa\nbbbb", "cccc"]);
    });

    test("continues a line longer than a page on the next page", () => {
      const source = `short\n${"x".repeat(25)}\nend`;
      const limits = { maxLines: 100, maxChars: 10 };
      const pages = splitCodePages(source, limits);
      expect(pageText(source, limits)).toEqual(["short", "xxxxxxxxxx", "xxxxxxxxxx", "xxxxx\nend"]);
      expect(pages.map(({ firstLine, lastLine }) => [firstLine, lastLine])).toEqual([
        [1, 1],
        [2, 2],
        [2, 2],
        [2, 3],
      ]);
    });

    test("finds the page holding a line", () => {
      const pages = splitCodePages(text(7), { maxLines: 3, maxChars: 1_000 });
      expect(codePageForLine(pages, 1)).toBe(0);
      expect(codePageForLine(pages, 4)).toBe(1);
      expect(codePageForLine(pages, 7)).toBe(2);
      expect(codePageForLine(pages, 99)).toBe(2);
    });
  });
});

describe("file-handle.image-urls.test", () => {
  const created: string[] = [];
  const revoked: string[] = [];
  const createObjectURL = URL.createObjectURL;
  const revokeObjectURL = URL.revokeObjectURL;
  URL.createObjectURL = (blob: Blob) => {
    const url = createObjectURL.call(URL, blob);
    created.push(url);
    return url;
  };
  URL.revokeObjectURL = (url: string) => {
    revoked.push(url);
    revokeObjectURL.call(URL, url);
  };
  const live = () => created.filter((url) => !revoked.includes(url)).length;

  test("a file tab's image is a blob: URL, and closing the tab revokes it", async () => {
    const before = live();
    const bytes = new Uint8Array(4096).fill(3);
    const contents: FileContents = { bytes, size: bytes.length, modifiedAt: "2026-12-12T00:00:00.000Z", revision: "r1" };
    const base = hostFileSession({} as HostStore);
    const session = {
      ...base,
      observe: async () => ({ initial: { status: "missing" as const }, unsubscribe() {} }),
      read: async () => contents,
    };
    const handle = new FileHandle(session, { cwd: "/work", path: "assets/logo.png" }, "/work/assets/logo.png");
    const url = await handle.file.url();
    expect(url.startsWith("blob:")).toBe(true);
    expect(live()).toBe(before + 1);
    handle.dispose();
    expect(live()).toBe(before);
  });
});

describe("filter-keyboard.test", () => {
  function field(focused: boolean) {
    const calls = { blur: 0 };
    return { calls, handle: { isFocused: () => focused, blur: () => (calls.blur += 1) } };
  }

  describe("releaseFilterKeyboard", () => {
    test("on native a focused filter is blurred", () => {
      const filter = field(true);
      releaseFilterKeyboard(filter.handle, true);
      expect(filter.calls.blur).toBe(1);
    });
    test("a filter without the focus is left alone, so is another input's", () => {
      const filter = field(false);
      releaseFilterKeyboard(filter.handle, true);
      expect(filter.calls.blur).toBe(0);
    });
    test("the Mac has no software keyboard: nothing is blurred", () => {
      const filter = field(true);
      releaseFilterKeyboard(filter.handle, false);
      expect(filter.calls.blur).toBe(0);
    });
    test("no filter field yet is fine", () => {
      releaseFilterKeyboard(undefined, true);
    });
  });
});

describe("markdown-document.test", () => {
  /** Front matter of flat `keyN: value` lines, at least `length` characters long. */
  function frontMatterOf(length: number): string[] {
    const lines: string[] = [];
    let size = -1;
    for (let index = 0; size < length; index++) {
      const line = `key${index}: value`;
      lines.push(line);
      size += line.length + 1;
    }
    return lines;
  }

  describe("parseMarkdownPreviewDocument", () => {
    test("separates front matter from the Markdown body", () => {
      expect(parseMarkdownPreviewDocument("---\ntitle: Plan\ntags: [a, b]\n---\n# Body\n")).toEqual({
        frontMatter: [
          { key: "title", value: "Plan" },
          { key: "tags", value: "a, b" },
        ],
        body: "# Body\n",
      });
    });

    test("keeps a document without front matter whole", () => {
      expect(parseMarkdownPreviewDocument("# Title\n")).toEqual({ frontMatter: [], body: "# Title\n" });
    });

    test("keeps front matter over the cap as part of the document, without parsing it", () => {
      const keys = frontMatterOf(MAX_FRONT_MATTER_LENGTH + 1);
      const source = `---\n${keys.join("\n")}\n---\n# Body\n`;
      expect(parseMarkdownPreviewDocument(source)).toEqual({ frontMatter: [], body: source });
    });

    test("parses front matter just under the cap", () => {
      const keys = frontMatterOf(MAX_FRONT_MATTER_LENGTH - 32);
      const frontMatter = keys.join("\n");
      expect(frontMatter.length).toBeLessThanOrEqual(MAX_FRONT_MATTER_LENGTH);
      const document = parseMarkdownPreviewDocument(`---\n${frontMatter}\n---\n# Body\n`);
      expect(document.frontMatter).toHaveLength(keys.length);
      expect(document.body).toBe("# Body\n");
    });
  });
});

describe("markdown-images.test", () => {
  describe("isLocalImageSource", () => {
    test("knows a file source from a web address", () => {
      expect(isLocalImageSource("a/b.png")).toBe(true);
      expect(isLocalImageSource("/abs/b.png")).toBe(true);
      expect(isLocalImageSource("file:///abs/b.png")).toBe(true);
      expect(isLocalImageSource("https://x.dev/b.png")).toBe(false);
      expect(isLocalImageSource("//x.dev/b.png")).toBe(false);
      expect(isLocalImageSource("data:image/png;base64,AA")).toBe(false);
      expect(isLocalImageSource("")).toBe(false);
    });
  });

  describe("imageMimeType", () => {
    test("names the types the image view shows", () => {
      expect(imageMimeType("a/b.PNG")).toBe("image/png");
      expect(imageMimeType("b.jpeg")).toBe("image/jpeg");
      expect(imageMimeType("b.svg")).toBe("image/svg+xml");
      expect(imageMimeType("b.txt")).toBeNull();
      expect(imageMimeType("Dockerfile")).toBeNull();
    });
  });
});

describe("paths.test", () => {
  describe("buildAbsoluteExplorerPath", () => {
    test("joins a folder and an entry", () => {
      expect(buildAbsoluteExplorerPath({ folderRoot: "/repo/", entryPath: "src/a.ts" })).toBe("/repo/src/a.ts");
      expect(buildAbsoluteExplorerPath({ folderRoot: "C:\\repo\\", entryPath: "src/a.ts" })).toBe("C:\\repo\\src\\a.ts");
      expect(buildAbsoluteExplorerPath({ folderRoot: "/repo", entryPath: "." })).toBe("/repo");
      expect(buildAbsoluteExplorerPath({ folderRoot: "/repo", entryPath: "/elsewhere/a.ts" })).toBe("/elsewhere/a.ts");
    });

    test("keeps the filesystem root absolute", () => {
      const cases: [string, string, string][] = [
        ["/", ".", "/"],
        ["/", "usr/bin", "/usr/bin"],
        ["C:\\", ".", "C:\\"],
        ["C:/", "Users", "C:/Users"],
      ];
      for (const [folderRoot, entryPath, expected] of cases) {
        expect(buildAbsoluteExplorerPath({ folderRoot, entryPath })).toBe(expected);
      }
    });
  });

  describe("resolveExplorerActionPaths", () => {
    test("reveals an entry of a folder at the filesystem root by its absolute path", () => {
      expect(resolveExplorerActionPaths({ path: "usr/bin", root: "/" })).toEqual({ absolute: "/usr/bin", relative: "usr/bin" });
    });
  });
});

describe("tree.test", () => {
  const entry = (name: string, kind: "file" | "directory", size = 0, modifiedAt = "2026-01-01T00:00:00.000Z"): ExplorerEntry => ({
    name,
    path: name,
    kind,
    size,
    modifiedAt,
  });

  const root: ExplorerDirectory = {
    path: ".",
    entries: [
      entry("zeta.txt", "file", 1, "2026-03-01T00:00:00.000Z"),
      entry("src", "directory"),
      entry("Alpha.md", "file", 999, "2026-01-01T00:00:00.000Z"),
      entry("assets", "directory"),
      entry("beta file 10.txt", "file"),
      entry("beta file 2.txt", "file"),
      entry(".env", "file"),
    ],
  };

  describe("flattenExplorerTree", () => {
    test("lists folders first, then by name, whatever the size or time", () => {
      const rows = flattenExplorerTree({ directories: new Map([[".", root]]), expandedPaths: new Set(["."]), showHiddenFiles: true });
      expect(rows.map((row) => row.entry.name)).toEqual(["assets", "src", ".env", "Alpha.md", "beta file 10.txt", "beta file 2.txt", "zeta.txt"]);
    });

    test("hides hidden entries unless asked to show them", () => {
      const rows = flattenExplorerTree({ directories: new Map([[".", root]]), expandedPaths: new Set(["."]), showHiddenFiles: false });
      expect(rows.map((row) => row.entry.name)).not.toContain(".env");
    });

    test("lists an expanded folder's entries under it, one level deeper", () => {
      const src: ExplorerDirectory = { path: "src", entries: [entry("b.ts", "file"), entry("a.ts", "file")] };
      const rows = flattenExplorerTree({
        directories: new Map([
          [".", root],
          ["src", src],
        ]),
        expandedPaths: new Set([".", "src"]),
        showHiddenFiles: false,
      });
      const names = rows.map((row) => [row.entry.name, row.depth]);
      expect(names.slice(0, 4)).toEqual([
        ["assets", 0],
        ["src", 0],
        ["a.ts", 1],
        ["b.ts", 1],
      ]);
    });
  });
});
