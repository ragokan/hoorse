// The browser command policy (browser/policy.ts): what reaches Ardia, in the form trustme sends it.
import { describe, expect, test } from "bun:test";
import {
  ALLOWED_COMMANDS,
  checkCommand,
  filesOf,
  REFUSED_COMMANDS,
  render,
  shellWords,
  type Checked,
} from "./policy";

const BACKTICK = String.fromCharCode(96);
const NUL = String.fromCharCode(0);

const ok = (command: string, args: string[] = [], stdin?: string): Checked => {
  const verdict = checkCommand(command, args, stdin);
  if (!verdict.ok)
    throw new Error(command + " " + args.join(" ") + " was refused: " + verdict.reason);
  return verdict.checked;
};
const no = (command: string, args: string[] = [], stdin?: string): string => {
  const verdict = checkCommand(command, args, stdin);
  if (verdict.ok)
    throw new Error(
      command + " " + args.join(" ") + " was allowed: " + JSON.stringify(verdict.checked),
    );
  return verdict.reason;
};
/** What Ardia gets, with files as "<upload:path>" and "<output:path>". */
const sent = (checked: Checked) =>
  render(checked, (arg) =>
    "upload" in arg ? "<upload:" + arg.upload + ">" : "<output:" + arg.output + ">",
  );

describe("allowed commands, sent in canonical form", () => {
  test("reading and acting on pages", () => {
    expect(sent(ok("open", ["https://example.com/jobs"]))).toEqual({
      command: "open",
      args: ["https://example.com/jobs"],
    });
    expect(sent(ok("snapshot -i"))).toEqual({ command: "snapshot", args: ["--interactive"] });
    expect(sent(ok("fill", ["@e4", "Ana Ruiz"]))).toEqual({
      command: "fill",
      args: ["@e4", "Ana Ruiz"],
    });
    expect(sent(ok("click", ["@e3", "--new-tab"]))).toEqual({
      command: "click",
      args: ["--new-tab", "@e3"],
    });
    expect(sent(ok("read", ["-s", "main", "--links", "/p/"]))).toEqual({
      command: "read",
      args: ["--selector", "main", "--links", "/p/"],
    });
    expect(sent(ok("find", ["role", "button", "click", "--name", "Save"]))).toEqual({
      command: "find",
      args: ["--name", "Save", "role", "button", "click"],
    });
    for (const command of [
      "back",
      "forward",
      "reload",
      "links",
      "form",
      "query .card",
      "close",
      "tools",
      "vitals",
      "console",
    ])
      ok(command);
  });

  test("Ardia's aliases resolve to the command's own name, any case", () => {
    expect(ok("goto", ["example.com"]).command).toBe("open");
    expect(ok("NAVIGATE", ["example.com"]).command).toBe("open");
    expect(ok("js", ["document.title"]).command).toBe("eval");
    expect(ok("snap").command).toBe("snapshot");
    expect(ok("shot").command).toBe("screenshot");
    expect(ok("key", ["Enter"]).command).toBe("press");
    expect(ok("quit").command).toBe("close");
  });

  test("flags as --name=value, booleans with a true value, and values that look like flags", () => {
    expect(sent(ok("click", ["--selector=#save"]))).toEqual({
      command: "click",
      args: ["--selector", "#save"],
    });
    expect(sent(ok("click", ["@e1", "--new-tab=true"]))).toEqual({
      command: "click",
      args: ["--new-tab", "@e1"],
    });
    expect(no("click", ["@e1", "--new-tab=no"])).toContain("takes no value");
    expect(sent(ok("wait", ["--text", "-5 items"]))).toEqual({
      command: "wait",
      args: ["--text", "-5 items"],
    });
    expect(no("click", ["--selector"])).toContain("needs a value");
  });

  test("a word that could pass for a flag goes after --, and a negative number is a word", () => {
    expect(sent(ok("fill", ["@e1", "--", "-hello-"]))).toEqual({
      command: "fill",
      args: ["--", "@e1", "-hello-"],
    });
    expect(sent(ok("scroll", ["down", "-300"]))).toEqual({
      command: "scroll",
      args: ["down", "-300"],
    });
    expect(sent(ok("fill", ["@e1", "-.5"]))).toEqual({ command: "fill", args: ["@e1", "-.5"] });
  });

  test("subcommands come first, with their own flags", () => {
    expect(sent(ok("network", ["requests", "--reload", "--type", "xhr,fetch"]))).toEqual({
      command: "network",
      args: ["requests", "--reload", "--type", "xhr,fetch"],
    });
    expect(no("network", ["--reload", "requests"])).toContain("network takes one of these first");
    expect(sent(ok("storage", ["local", "set", "theme", "dark"]))).toEqual({
      command: "storage",
      args: ["local", "set", "theme", "dark"],
    });
    expect(sent(ok("tab", ["new", "--label", "jobs", "https://a.example"]))).toEqual({
      command: "tab",
      args: ["new", "--label", "jobs", "https://a.example"],
    });
    expect(ok("tab", ["t2"])).toEqual({ command: "tab", args: ["t2"], tabSwitch: "t2" });
    expect(sent(ok("snapshot", ["find", "Save", "-i"]))).toEqual({
      command: "snapshot",
      args: ["find", "--interactive", "Save"],
    });
    expect(sent(ok("get", ["text", "-s", "#title"]))).toEqual({
      command: "get",
      args: ["text", "--selector", "#title"],
    });
    expect(sent(ok("mouse", ["click", "10", "20", "--count", "2"]))).toEqual({
      command: "mouse",
      args: ["click", "--count", "2", "10", "20"],
    });
    expect(no("get", ["cdp-url"])).toContain("get takes one of these first");
    expect(no("network", ["requests", "--abort"])).toContain("--abort");
    expect(no("route", ["https://x"])).toContain("isn't a browser command");
  });

  test("a command's --help passes, and nothing else with it", () => {
    expect(sent(ok("click", ["--help"]))).toEqual({ command: "click", args: ["--help"] });
    expect(no("cdp", ["--help"])).toContain("cdp isn't available");
    expect(no("click", ["@e1", "--help"])).toContain("--help");
  });

  test("the lists say what's allowed and refused", () => {
    expect(ALLOWED_COMMANDS).toContain("open");
    expect(ALLOWED_COMMANDS).toContain("batch");
    for (const command of ALLOWED_COMMANDS) expect(REFUSED_COMMANDS).not.toContain(command);
  });
});

describe("refused, with a reason the model sees", () => {
  test("every refused command", () => {
    const reasons: Record<string, string> = {};
    for (const command of [
      "cdp",
      "cookies",
      "state",
      "clipboard",
      "stream",
      "record",
      "trace",
      "profiler",
      "perf",
      "diff",
      "script",
      "plugin",
      "auth",
      "session",
      "text",
      "here",
      "window",
      "flow",
    ])
      reasons[command] = no(command, ["anything"]);
    expect(Object.keys(reasons).sort()).toEqual([...REFUSED_COMMANDS]);
    expect(reasons.cdp).toContain("Raw DevTools");
    expect(reasons.cookies).toContain("logins");
    expect(reasons.auth).toContain("Saved logins");
    expect(reasons.script).toContain("batch");
    // Case doesn't get around it.
    expect(no("CDP", ["Browser.getVersion"])).toBe(reasons.cdp!);
    expect(no("Cookies", ["get"])).toBe(reasons.cookies!);
  });

  test("refused subcommands", () => {
    expect(no("network", ["har", "start"])).toContain("HAR");
    expect(no("network", ["har", "stop", "/tmp/x.har"])).toContain("HAR");
    expect(no("set", ["permission", "geolocation"])).toContain("permissions");
    for (const sub of ["set", "rm"])
      expect(no("notes", [sub, "example.com", "x"])).toContain("appending");
    expect(no("notes", ["approve", "example.com"])).toContain("owner");
    for (const sub of ["run", "save", "heal", "list", "rm"])
      expect(no("flow", [sub, "jobs"])).toContain("Use batch");
    expect(no("close", ["--all"])).toContain("other runs");
  });

  test("flags that write or read files outside the folder", () => {
    const cases: Array<[string, string[]]> = [
      ["eval", ["document.title", "--out", "/tmp/x.json"]],
      ["read", ["--out", "/tmp/page.txt"]],
      ["read", ["--out=/tmp/page.txt"]],
      ["snapshot", ["--with-screenshot", "/tmp/x.png"]],
      ["fill-otp", ["--profile", "github"]],
      ["wait", ["--download", "/tmp/x"]],
      ["open", ["https://x", "--headers", "{}"]],
    ];
    for (const [command, args] of cases) expect(no(command, args)).toMatch(/isn't allowed with/);
    expect(no("eval", ["1", "--out", "x"])).toContain("writes a file outside your folder");
    expect(no("open", ["https://x", "--init-script", "/tmp/a.js"])).toContain("--init-script");
    expect(no("open", ["https://x", "--enable", "react-devtools"])).toContain("--enable");
    expect(no("screenshot", ["--screenshot-dir", "/tmp"])).toContain("--screenshot-dir");
  });

  test("an unknown flag is refused, so a flag a later Ardia adds is refused until it's listed", () => {
    expect(no("click", ["@e1", "--frobnicate"])).toBe(
      BACKTICK +
        "--frobnicate" +
        BACKTICK +
        " isn't allowed with click. Run click --help for its flags.",
    );
    expect(no("read", ["--save-to", "/tmp/x"])).toContain("--save-to");
    expect(no("open", ["https://x", "-x"])).toContain("-x");
    expect(no("pdf", ["files/a.pdf", "--path", "/tmp/b.pdf"])).toContain("--path");
  });

  test("session, namespace and browser flags are refused anywhere, even as words", () => {
    const names = [
      "--session",
      "--namespace",
      "--data-dir",
      "--port",
      "--cdp",
      "--ws",
      "--socket",
      "--idle-timeout",
      "--no-content-boundaries",
      "--show",
    ];
    for (const name of names) {
      expect(no("click", ["@e1", name, "other"])).toContain(name);
      expect(no("click", ["@e1", name + "=other"])).toContain(name);
      // After --, as a value, or in another case.
      expect(no("fill", ["@e1", "--", name])).toContain(name);
      expect(no("wait", ["--text", name])).toContain(name);
      expect(no("fill", ["@e1", name.toUpperCase()])).toContain(name);
      expect(no("batch", [], "click @e1\nfill @e2 " + name + "\n")).toContain(name);
      expect(no("batch", [name, "x"])).toContain(name);
    }
  });

  test("unknown commands and bad input", () => {
    expect(no("frobnicate")).toContain("isn't a browser command");
    expect(no("  ")).toContain("Name a command");
    expect(no("click", ["@e1" + NUL])).toContain("NUL");
    expect(
      no(
        "click",
        Array.from({ length: 300 }, () => "x"),
      ),
    ).toContain("At most");
  });
});

describe("stdin", () => {
  test("only where the command reads it", () => {
    expect(sent(ok("eval", ["--stdin"], "document.title"))).toEqual({
      command: "eval",
      args: ["--stdin"],
      stdin: "document.title",
    });
    expect(no("eval", [], "document.title")).toContain("add --stdin");
    expect(no("eval", ["--stdin"])).toContain("give it in stdin");
    expect(no("click", ["@e1"], "anything")).toContain("doesn't read stdin");
    expect(sent(ok("read", ["-"], "https://a.example\nhttps://b.example")).stdin).toBe(
      "https://a.example\nhttps://b.example",
    );
    expect(sent(ok("notes", ["append", "-"], "Save is the blue button")).args).toEqual([
      "append",
      "-",
    ]);
    expect(sent(ok("tool", ["search", "-", "--yes"], "{}")).args).toEqual(["--yes", "search", "-"]);
  });
});

describe("batch", () => {
  test("lines from stdin go to Ardia only as JSON arrays trustme built", () => {
    const stdin = [
      "# fill the form",
      "",
      "fill @e4 'Ana Ruiz'",
      'fill @e5 "say \\"hi\\" \\\\ there"',
      "type @e6 back\\ slash",
      '["select", "@e7", "Clients"]',
      "  click @e9 --no-changes  ",
      "snap -i",
    ].join("\n");
    const out = sent(ok("batch", ["--bail"], stdin));
    expect(out.command).toBe("batch");
    expect(out.args).toEqual(["--bail"]);
    expect(out.stdin!.endsWith("\n")).toBe(true);
    expect(
      out
        .stdin!.trimEnd()
        .split("\n")
        .map((line) => JSON.parse(line)),
    ).toEqual([
      ["fill", "@e4", "Ana Ruiz"],
      ["fill", "@e5", 'say "hi" \\ there'],
      ["type", "@e6", "back slash"],
      ["select", "@e7", "Clients"],
      ["click", "--no-changes", "@e9"],
      ["snapshot", "--interactive"],
    ]);
  });

  test("lines given as words work too, but not both", () => {
    expect(sent(ok("batch", ["click @e1", '["fill","@e2","x y"]'])).stdin).toBe(
      '["click","@e1"]\n["fill","@e2","x y"]\n',
    );
    expect(no("batch", ["click @e1"], "click @e2")).toContain("not both");
  });

  test("each line meets the same policy, named by its line number", () => {
    expect(no("batch", [], "click @e1\ncdp Browser.close\n")).toBe(
      "Line 2 (cdp Browser.close): Raw DevTools calls reach everything in the browser, so cdp isn't available.",
    );
    expect(no("batch", [], "click @e1\nbatch\n")).toContain("can't hold another batch");
    expect(no("batch", [], "eval --stdin\n")).toContain("can't read stdin");
    expect(no("batch", [], '["click", "@e1", "--out", "/tmp/x"]')).toContain("--out");
    expect(no("batch", [], "fill @e1 '--session'")).toContain("--session");
    expect(no("batch", [], "fill @e1 'open quote")).toContain("quote that isn't closed");
    expect(no("batch", [], '["click", 1]')).toContain("JSON array of strings");
    expect(no("batch", [], "[not json")).toContain("JSON array of strings");
    expect(no("batch", [], "# only a comment\n\n")).toContain("at least one command");
    expect(no("batch", ["--out", "/tmp/x"], "click @e1")).toContain("--out");
    expect(no("batch", [], Array.from({ length: 201 }, () => "click @e1").join("\n"))).toContain(
      "at most 200",
    );
  });

  test("files inside a batch are placeholders like anywhere else", () => {
    const checked = ok("batch", [], "upload #cv files/cv.pdf\nscreenshot files/after.png\n");
    expect(filesOf(checked)).toEqual([{ upload: "files/cv.pdf" }, { output: "files/after.png" }]);
    expect(sent(checked).stdin).toBe(
      '["upload","#cv","<upload:files/cv.pdf>"]\n["screenshot","--out","<output:files/after.png>"]\n',
    );
  });

  test("shell words", () => {
    expect(shellWords('a \'b c\' "d \\"e\\"" f\\ g')).toEqual(["a", "b c", 'd "e"', "f g"]);
    expect(shellWords("'it''s'")).toEqual(["its"]);
    expect(shellWords('"a\\nb"')).toEqual(["a\\nb"]);
    expect(shellWords("''")).toEqual([""]);
    expect(shellWords("a 'b")).toBeUndefined();
    expect(shellWords('a "b')).toBeUndefined();
    expect(shellWords("a\\")).toBeUndefined();
  });
});

describe("files become placeholders, checked in browser/files.ts", () => {
  test("upload reads, download and pdf write", () => {
    expect(sent(ok("upload", ["#cv", "files/cv.pdf", "files/cover.txt"]))).toEqual({
      command: "upload",
      args: ["#cv", "<upload:files/cv.pdf>", "<upload:files/cover.txt>"],
    });
    expect(sent(ok("download", ["@e5", "files/report.pdf"]))).toEqual({
      command: "download",
      args: ["@e5", "<output:files/report.pdf>"],
    });
    expect(sent(ok("pdf", ["files/page.pdf", "--landscape"]))).toEqual({
      command: "pdf",
      args: ["--landscape", "<output:files/page.pdf>"],
    });
    expect(no("upload", ["#cv"])).toContain("upload takes");
    expect(no("download", ["@e5"])).toContain("download takes");
    expect(no("pdf", [])).toContain("pdf takes");
    expect(no("upload", ["#cv", "~/.ssh/id_ed25519"])).toContain("your folder");
    expect(no("pdf", ["~/x.pdf"])).toContain("your folder");
  });

  test("screenshot: a picture inline, or a path in the folder, as Ardia tells them apart", () => {
    const shot = (...args: string[]) => sent(ok("screenshot", args)).args;
    expect(shot()).toEqual([]);
    expect(shot("--full", "--scale", "0.5", "--marks")).toEqual([
      "--full",
      "--scale",
      "0.5",
      "--marks",
    ]);
    expect(shot("files/a.png")).toEqual(["--out", "<output:files/a.png>"]);
    expect(shot("page.jpg")).toEqual(["--out", "<output:page.jpg>"]);
    expect(shot("#main")).toEqual(["--selector", "#main"]);
    expect(shot("@e5")).toEqual(["--selector", "@e5"]);
    expect(shot("#main", "files/a.png")).toEqual([
      "--selector",
      "#main",
      "--out",
      "<output:files/a.png>",
    ]);
    // A second word is the path, whatever it looks like.
    expect(shot("#main", "notes")).toEqual(["--selector", "#main", "--out", "<output:notes>"]);
    expect(shot("--out", "files/a.png")).toEqual(["--out", "<output:files/a.png>"]);
    expect(shot("-s", "#x", "files/a.png")).toEqual([
      "--selector",
      "#x",
      "--out",
      "<output:files/a.png>",
    ]);
    expect(shot("--annotate", "-f", "files/a.png")).toEqual([
      "--annotate",
      "--full",
      "--out",
      "<output:files/a.png>",
    ]);
    expect(no("screenshot", ["-s", "#x", "--out", "a.png", "b.png"])).toContain("once");
    expect(no("screenshot", ["~/Desktop/x.png"])).toContain("your folder");
  });
});

describe("agents stay out of the owner's tabs and off the owner's screen", () => {
  test("here, tab active, window and --show are refused", () => {
    expect(no("here")).toContain("open <url>");
    expect(no("here", ["--read"])).toContain("owner's own tab");
    expect(no("tab", ["active"])).toContain("owner's own tab");
    expect(no("tab", ["ACTIVE"])).toContain("owner's own tab");
    expect(no("window", ["new", "https://a.example"])).toContain("tab new");
    for (const [command, args] of [
      ["open", ["https://a.example", "--show"]],
      ["tab", ["new", "--show", "https://a.example"]],
      ["tab", ["t2", "--show=true"]],
      ["click", ["@e1", "--show"]],
    ] as const)
      expect(no(command, [...args])).toContain("--show");
    expect(no("batch", [], "open https://a.example --show\n")).toContain("--show");
    expect(no("batch", [], "here\n")).toContain("owner's own tab");
    expect(no("batch", [], "tab active\n")).toContain("owner's own tab");
  });

  test("a tab switch names a t-number, on a call of its own, for the caller to check", () => {
    expect(ok("tab", ["t12"]).tabSwitch).toBe("t12");
    for (const target of [["tab-0001"], ["Google"], ["t2", "t3"], ["targetid123"]])
      expect(no("tab", target)).toContain("t-number");
    expect(no("batch", [], "click @e1\ntab t2\n")).toContain("not inside a batch");
    // Listing, opening and closing tabs of its own stay, and aren't switches.
    for (const args of [[], ["list"], ["new", "https://a.example"], ["close"], ["close", "t3"]])
      expect(ok("tab", args).tabSwitch).toBeUndefined();
    expect(sent(ok("batch", [], "tab new https://a.example\ntab close\n")).stdin).toBe(
      '["tab","new","https://a.example"]\n["tab","close"]\n',
    );
  });

  test("--no-changes and --no-text only on batch lines (ardia mcp refuses them on a command)", () => {
    for (const flag of ["--no-changes", "--no-text"]) {
      expect(no("click", ["@e1", flag])).toContain("only on a batch line");
      expect(sent(ok("batch", [], "click @e1 " + flag + "\n")).stdin).toBe(
        JSON.stringify(["click", flag, "@e1"]) + "\n",
      );
    }
  });
});
