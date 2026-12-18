// The desktop targets (desktop/editors.ts: Zed and Finder; LaunchServices last) over a fake runtime. Nothing launches:
// the fake records each attempt, and a command not installed fails with ENOENT as a missing one does.
//   nsh test src/app/desktop/editors.test.ts
import { describe, expect, test } from "nsh/test";
import { configureDesktopEditors, hasDesktopOpenBridge, openDesktopTarget, type OpenDesktopTargetInput } from "./editors";

const ZED_TOOL = "/Applications/Zed.app/Contents/MacOS/cli";
const ZED_TOOL_HOME = "/Users/me/Applications/Zed.app/Contents/MacOS/cli";
const OPEN = "open";
const ZED_BUNDLE = "dev.zed.Zed";

interface Fake {
  launches: { command: string; args: readonly string[] }[];
  attempts: string[];
  revealed: string[];
  log: string[];
}

/**
 * A runtime with `installed` commands and `existing` paths (every path exists when omitted). `applications`
 * are the bundle ids LaunchServices knows (`open -b` exits 1 for another); `noOpen` is a Mac without `open`.
 */
async function withFake(
  options: {
    installed?: readonly string[];
    existing?: (path: string) => boolean;
    failWith?: string;
    failures?: Readonly<Record<string, string>>;
    available?: boolean;
    applications?: readonly string[];
    noOpen?: boolean;
    loginPath?: string | null;
    denied?: readonly string[];
  },
  body: (fake: Fake) => Promise<void>,
): Promise<Fake> {
  const fake: Fake = { launches: [], attempts: [], revealed: [], log: [] };
  const restore = configureDesktopEditors({
    available: options.available ?? true,
    home: () => "/Users/me",
    loginPath: () => {
      fake.log.push("loginPath");
      return options.loginPath ?? null;
    },
    ensureEnv: async () => {
      fake.log.push("ensureEnv");
    },
    pathExists: async (path) => options.existing?.(path) ?? true,
    revealPath: async (path) => void fake.revealed.push(path),
    spawnDetached: ({ command, args }) => {
      fake.attempts.push(command);
      fake.log.push(command);
      if ((options.denied ?? []).includes(command)) throw Object.assign(new Error(`spawn ${command} ERR_ACCESS_DENIED`), { code: "ERR_ACCESS_DENIED" });
      const failure = options.failures?.[command];
      if (failure) throw Object.assign(new Error(`spawn ${command} ${failure}`), { code: failure });
      if (!(options.installed ?? []).includes(command)) throw Object.assign(new Error(`spawn ${command} ENOENT`), { code: "ENOENT" });
      if (options.failWith) throw Object.assign(new Error(`spawn ${command} ${options.failWith}`), { code: options.failWith });
      fake.launches.push({ command, args: [...args] });
    },
    runToExit: async ({ command, args }) => {
      fake.attempts.push(command);
      if (command !== OPEN || options.noOpen) throw Object.assign(new Error(`spawn ${command} ENOENT`), { code: "ENOENT" });
      const bundleId = args[args.indexOf("-b") + 1];
      if (bundleId === undefined || !(options.applications ?? []).includes(bundleId)) return 1;
      fake.launches.push({ command, args: [...args] });
      return 0;
    },
  });
  try {
    await body(fake);
  } finally {
    restore();
  }
  return fake;
}

async function rejection(input: OpenDesktopTargetInput): Promise<string> {
  try {
    await openDesktopTarget(input);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return "resolved";
}

const hexJson = (value: unknown) => Array.from(new TextEncoder().encode(JSON.stringify(value)), (b) => b.toString(16).padStart(2, "0")).join("");

test("a test that stubs the launches but not LaunchServices gets a LaunchServices that knows no app", async () => {
  // The guard that keeps a test's `open -b` from starting the real editor on the machine running it.
  const spawned: string[] = [];
  const restore = configureDesktopEditors({
    available: true,
    home: () => "/Users/me",
    pathExists: async () => true,
    spawnDetached: ({ command }) => {
      spawned.push(command);
      throw Object.assign(new Error(`spawn ${command} ENOENT`), { code: "ENOENT" });
    },
  });
  try {
    expect(await rejection({ editorId: "zed", workspacePath: "/repo" })).toBe("Zed isn't installed");
  } finally {
    restore();
  }
  expect(spawned).toEqual(["zed", ZED_TOOL, ZED_TOOL_HOME]);
});

test("launches only where the desktop app runs", async () => {
  await withFake({ installed: ["zed"], available: false }, async (fake) => {
    expect(hasDesktopOpenBridge()).toBe(false);
    expect(await rejection({ editorId: "zed", workspacePath: "/repo" })).toBe("Desktop editor bridge is unavailable");
    expect(fake.attempts).toEqual([]);
  });
});

test("names the folder when refusing a relative path, and refuses missing paths before launching", async () => {
  await withFake({ installed: ["zed"], existing: (path) => path === "/repo" }, async (fake) => {
    expect(await rejection({ editorId: "zed", workspacePath: "repo" })).toBe("Editor target folder path must be an absolute local path");
    expect(await rejection({ editorId: "zed", workspacePath: "/gone" })).toBe("Path does not exist: /gone");
    expect(await rejection({ editorId: "zed", workspacePath: "/repo", filePath: "/repo/gone.ts" })).toBe("Path does not exist: /repo/gone.ts");
    expect(fake.attempts).toEqual([]);
  });
});

describe("Zed", () => {
  test("opens a folder, and a file at its line and column", async () => {
    const fake = await withFake({ installed: ["zed"] }, async () => {
      await openDesktopTarget({ editorId: "zed", workspacePath: "/repo" });
      await openDesktopTarget({ editorId: "zed", workspacePath: "/repo", filePath: "/repo/a.ts" });
      await openDesktopTarget({ editorId: "zed", workspacePath: "/repo", filePath: "/repo/a.ts", line: 12 });
      await openDesktopTarget({ editorId: "zed", workspacePath: "~/repo", filePath: "~/repo/a.ts", line: 12, column: 4 });
    });
    expect(fake.launches).toEqual([
      { command: "zed", args: ["/repo"] },
      { command: "zed", args: ["/repo", "/repo/a.ts"] },
      { command: "zed", args: ["/repo", "/repo/a.ts:12"] },
      { command: "zed", args: ["/Users/me/repo", "/Users/me/repo/a.ts:12:4"] },
    ]);
  });

  test("tries `zed`, then the tool inside the app bundle, and looks for nothing else", async () => {
    const fake = await withFake({ installed: [ZED_TOOL] }, async () => {
      await openDesktopTarget({ editorId: "zed", workspacePath: "/repo" });
    });
    expect(fake.attempts).toEqual(["zed", ZED_TOOL]);
    expect(fake.launches).toEqual([{ command: ZED_TOOL, args: ["/repo"] }]);
  });

  test("says Zed isn't installed once every launch, LaunchServices included, has failed", async () => {
    const fake = await withFake({}, async () => {
      expect(await rejection({ editorId: "zed", workspacePath: "/repo" })).toBe("Zed isn't installed");
    });
    expect(fake.attempts).toEqual(["zed", ZED_TOOL, ZED_TOOL_HOME, OPEN]);
    const noOpen = await withFake({ noOpen: true }, async () => {
      expect(await rejection({ editorId: "zed", workspacePath: "/repo" })).toBe("Zed isn't installed");
    });
    expect(noOpen.attempts).toEqual(["zed", ZED_TOOL, ZED_TOOL_HOME, OPEN]);
  });

  test("asks LaunchServices for Zed by bundle id when no command is found, without the line", async () => {
    const fake = await withFake({ applications: [ZED_BUNDLE] }, async () => {
      await openDesktopTarget({ editorId: "zed", workspacePath: "/repo" });
      // LaunchServices carries paths, not a line: the position is dropped on this route.
      await openDesktopTarget({ editorId: "zed", workspacePath: "/repo", filePath: "/repo/a.ts", line: 3, column: 2 });
    });
    expect(fake.attempts).toEqual(["zed", ZED_TOOL, ZED_TOOL_HOME, OPEN, "zed", ZED_TOOL, ZED_TOOL_HOME, OPEN]);
    expect(fake.launches).toEqual([
      { command: OPEN, args: ["-b", ZED_BUNDLE, "/repo"] },
      { command: OPEN, args: ["-b", ZED_BUNDLE, "/repo", "/repo/a.ts"] },
    ]);
  });

  test("doesn't use LaunchServices when a command existed and failed to start", async () => {
    const fake = await withFake({ installed: ["zed"], failWith: "EIO", applications: [ZED_BUNDLE] }, async () => {
      expect(await rejection({ editorId: "zed", workspacePath: "/repo" })).toBe("spawn zed EIO");
    });
    expect(fake.attempts).toEqual(["zed"]);
  });

  test("opens another host's paths through Zed's zed://ssh link when no command is found", async () => {
    const fake = await withFake({ applications: [ZED_BUNDLE] }, async () => {
      await openDesktopTarget({ editorId: "zed", workspacePath: "/Users/me/repo", sshHost: "Laptop" });
      await openDesktopTarget({
        editorId: "zed",
        workspacePath: "/Users/me/My Repo #1",
        filePath: "/Users/me/My Repo #1/100% çay?.ts",
        line: 12,
        column: 4,
        sshHost: "laptop",
      });
    });
    expect(fake.launches).toEqual([
      { command: OPEN, args: ["-b", ZED_BUNDLE, "zed://ssh/laptop/Users/me/repo"] },
      {
        command: OPEN,
        args: ["-b", ZED_BUNDLE, "zed://ssh/laptop/Users/me/My%20Repo%20%231", "zed://ssh/laptop/Users/me/My%20Repo%20%231/100%25%20%C3%A7ay%3F.ts:12:4"],
      },
    ]);
  });

  test("opens another host's folder and file over SSH without touching this Mac", async () => {
    // No path exists here, and none is checked: they are the other host's.
    const fake = await withFake({ installed: ["zed"], existing: () => false }, async () => {
      await openDesktopTarget({ editorId: "zed", workspacePath: "/Users/me/repo", sshHost: "100.64.0.5" });
      await openDesktopTarget({ editorId: "zed", workspacePath: "/Users/me/repo/", sshHost: "Laptop.tail1234.ts.net" });
      await openDesktopTarget({ editorId: "zed", workspacePath: "/Users/me/repo", filePath: "/Users/me/repo/Makefile", sshHost: "laptop" });
      await openDesktopTarget({ editorId: "zed", workspacePath: "/Users/me/repo", filePath: "/Users/me/repo/src/app.ts", line: 12, column: 4, sshHost: "laptop" });
    });
    expect(fake.launches).toEqual([
      { command: "zed", args: ["ssh://100.64.0.5/Users/me/repo"] },
      { command: "zed", args: ["ssh://laptop.tail1234.ts.net/Users/me/repo/"] },
      { command: "zed", args: ["ssh://laptop/Users/me/repo", "ssh://laptop/Users/me/repo/Makefile"] },
      { command: "zed", args: ["ssh://laptop/Users/me/repo", "ssh://laptop/Users/me/repo/src/app.ts:12:4"] },
    ]);
    expect(fake.revealed).toEqual([]);
  });

  test("encodes each path segment so a name can't end or change the URL's path", async () => {
    const fake = await withFake({ installed: ["zed"] }, async () => {
      await openDesktopTarget({
        editorId: "zed",
        workspacePath: "/Users/me/My Repo #1",
        filePath: "/Users/me/My Repo #1/100% çay?.ts",
        line: 2,
        sshHost: "laptop",
      });
    });
    expect(fake.launches).toEqual([
      { command: "zed", args: ["ssh://laptop/Users/me/My%20Repo%20%231", "ssh://laptop/Users/me/My%20Repo%20%231/100%25%20%C3%A7ay%3F.ts:2"] },
    ]);
  });
});

describe("SSH addresses and paths", () => {
  const badHosts: [string, string][] = [
    ["an ssh option", "-oProxyCommand=open -a Calculator"],
    ["a user", "me@laptop"],
    ["a port", "laptop:22"],
    ["whitespace", "rag air"],
    ["a shell command", "laptop;rm -rf ~"],
    ["a URL", "laptop/../x"],
    ["an IPv6 literal", "[fd7a:115c:a1e0::1]"],
    ["a non-ASCII name", "rägair"],
    ["a newline", "laptop\n-oProxyCommand=x"],
    ["a control character", "rag\u0007air"],
    ["a percent escape", "%2doProxyCommand=x"],
    ["a plus", "laptop+x"],
    ["Remote - SSH's hex JSON with a user", hexJson({ hostName: "laptop", user: "root" })],
    ["Remote - SSH's hex JSON with a shell port", hexJson({ hostName: "x", port: "$(id)" })],
    ["hex JSON without a host name", hexJson({ user: "root", port: 2222 })],
    ["hex JSON before a DNS name", `${hexJson({ hostName: "x" })}.tail1234.ts.net`],
  ];
  const badPaths: [string, Partial<OpenDesktopTargetInput>][] = [
    ["a relative folder", { workspacePath: "repo" }],
    ["a home-relative folder", { workspacePath: "~/repo" }],
    ["a parent segment", { workspacePath: "/repo/../etc" }],
    ["a dot segment", { workspacePath: "/repo/./x" }],
    ["an empty segment", { workspacePath: "/repo//x" }],
    ["a colon read as a line", { workspacePath: "/repo", filePath: "/repo/a.ts:9" }],
    ["a control character", { workspacePath: "/repo\n--goto" }],
    ["an option-like file", { workspacePath: "/repo", filePath: "--folder-uri=x" }],
  ];

  for (const editorId of ["zed"] as const) {
    test(`${editorId}: refuses an address that isn't a hostname or IPv4 before a command, LaunchServices or a link`, async () => {
      const fake = await withFake({ applications: [ZED_BUNDLE] }, async () => {
        for (const [kind, sshHost] of badHosts) {
          const message = await rejection({ editorId, workspacePath: "/repo", sshHost });
          expect(`${kind}: ${message}`).toBe(`${kind}: This host's address can't be used over SSH`);
        }
      });
      expect(fake.attempts).toEqual([]);
    });

    test(`${editorId}: opens an address whose leading hex digits only read as a JSON number`, async () => {
      const fake = await withFake({ installed: ["zed"] }, async () => {
        await openDesktopTarget({ editorId, workspacePath: "/repo", sshHost: "34.1.2.3" });
      });
      expect(fake.launches).toEqual([
        { command: "zed", args: ["ssh://34.1.2.3/repo"] },
      ]);
    });

    test(`${editorId}: refuses a path the other host can't take as it is, before a command, LaunchServices or a link`, async () => {
      const fake = await withFake({ applications: [ZED_BUNDLE] }, async () => {
        for (const [kind, paths] of badPaths) {
          const message = await rejection({ editorId, sshHost: "laptop", workspacePath: "/repo", ...paths });
          expect(`${kind}: ${message.startsWith("This path can't open over SSH")}`).toBe(`${kind}: true`);
        }
      });
      expect(fake.attempts).toEqual([]);
    });
  }
});

describe("finding the editor", () => {
  test("tries the bundle tool in ~/Applications, keeping the file position", async () => {
    const zed = await withFake({ installed: [ZED_TOOL_HOME] }, async () => {
      await openDesktopTarget({ editorId: "zed", workspacePath: "/repo", filePath: "/repo/a.ts", line: 12, column: 4 });
    });
    expect(zed.attempts).toEqual(["zed", ZED_TOOL, ZED_TOOL_HOME]);
    expect(zed.launches).toEqual([{ command: ZED_TOOL_HOME, args: ["/repo", "/repo/a.ts:12:4"] }]);
  });

  test("finds the editor the login shell's PATH names, at its absolute path", async () => {
    const fake = await withFake({ installed: ["/opt/homebrew/bin/zed"], loginPath: "/opt/homebrew/bin:/usr/bin:/bin" }, async () => {
      await openDesktopTarget({ editorId: "zed", workspacePath: "/repo", filePath: "/repo/a.ts", line: 3 });
    });
    expect(fake.attempts).toEqual(["zed", "/opt/homebrew/bin/zed"]);
    expect(fake.launches).toEqual([{ command: "/opt/homebrew/bin/zed", args: ["/repo", "/repo/a.ts:3"] }]);
  });

  test("applies the login-shell environment before it reads the login PATH and first launches", async () => {
    const fake = await withFake({ installed: ["zed"] }, async () => {
      await openDesktopTarget({ editorId: "zed", workspacePath: "/repo" });
    });
    expect(fake.log).toEqual(["ensureEnv", "loginPath", "zed"]);
  });

  test("a non-executable PATH entry (EACCES/ENOTDIR/ENOEXEC) falls through like a missing one", async () => {
    for (const code of ["EACCES", "ENOTDIR", "ENOEXEC"]) {
      const fake = await withFake({ installed: [ZED_TOOL], failures: { zed: code } }, async () => {
        await openDesktopTarget({ editorId: "zed", workspacePath: "/repo" });
      });
      expect(fake.attempts).toEqual(["zed", ZED_TOOL]);
      expect(fake.launches).toEqual([{ command: ZED_TOOL, args: ["/repo"] }]);
    }
  });

  test("a candidate this runtime may not run falls through to the next", async () => {
    const fake = await withFake({ installed: [ZED_TOOL], denied: ["zed"] }, async () => {
      await openDesktopTarget({ editorId: "zed", workspacePath: "/repo" });
    });
    expect(fake.attempts).toEqual(["zed", ZED_TOOL]);
    expect(fake.launches).toEqual([{ command: ZED_TOOL, args: ["/repo"] }]);
  });
});

describe("Finder", () => {
  test("reveals folders, files and home-relative paths, and never opens them", async () => {
    const fake = await withFake({}, async () => {
      await openDesktopTarget({ editorId: "finder", workspacePath: "/repo" });
      await openDesktopTarget({ editorId: "finder", workspacePath: "/repo/a.ts" });
      await openDesktopTarget({ editorId: "finder", workspacePath: "~/Downloads/x" });
    });
    expect(fake.revealed).toEqual(["/repo", "/repo/a.ts", "/Users/me/Downloads/x"]);
    expect(fake.attempts).toEqual([]);
  });

  test("opens another host's paths only in an editor", async () => {
    const fake = await withFake({}, async () => {
      expect(await rejection({ editorId: "finder", workspacePath: "/repo", sshHost: "laptop" })).toBe("This target opens only paths on this Mac");
    });
    expect(fake.revealed).toEqual([]);
    expect(fake.attempts).toEqual([]);
  });
});