// The command policy for agents' browser calls (browser/README.md). Every command an agent sends
// through the act tool is checked here before Ardia sees it, and only the canonical form trustme
// builds is sent: the command's own name (aliases resolved), its subcommand words first, then its
// flags, then "--" when a word could pass for a flag, then the other words. A batch's lines are
// parsed here and sent as JSON-array lines, so the parse checked here is the one Ardia runs.
//
// The rules, from Ardia's own grammar (ardia browse <command> --help, ardia 0.7.0):
// - An allowlist of commands, each with an allowlist of flags. An unknown flag is refused, so a flag
//   a later Ardia adds (a new path, say) is refused until it's added here.
// - Flags that pick the session, the browser or Ardia's files are refused anywhere, even as words.
// - Refused commands and subcommands say why, in a line the model sees.
// - Files: upload reads agent-folder files (sent as private copies); download, pdf and screenshot
//   write agent-folder files (Ardia writes a private copy that trustme moves). The paths are
//   checked in browser/files.ts; here they become placeholders.
//
// Pure: no files, no processes.

export type FlagKind = "bool" | "value" | "multi";
type Flags = Readonly<Record<string, FlagKind>>;

/** A word of a checked command: a plain word, or a file trustme puts in place before sending. */
export type Arg = string | UploadArg | OutputArg;
export interface UploadArg {
  readonly upload: string;
}
export interface OutputArg {
  readonly output: string;
}

export interface CheckedLine {
  readonly command: string;
  readonly args: readonly Arg[];
  /**
   * "tab tN": a switch to that tab, allowed only to a tab this session opened. The policy can't
   * know that; the caller checks the session's own tab list right before sending.
   */
  readonly tabSwitch?: string;
}

export interface Checked extends CheckedLine {
  /** What Ardia reads on stdin (a batch's lines are rendered into it). */
  readonly stdin?: string;
  /** A batch's lines. */
  readonly lines?: readonly CheckedLine[];
}

export type Verdict =
  | { readonly ok: true; readonly checked: Checked }
  | { readonly ok: false; readonly reason: string };

interface SubSpec {
  readonly flags?: Flags;
  readonly aliases?: Readonly<Record<string, string>>;
}

interface Spec extends SubSpec {
  /** Subcommands: the first word must be one of these (unless optionalSub). */
  readonly subs?: Readonly<Record<string, SubSpec>>;
  /** The first word may be a subcommand, or not (snapshot find, tab new). */
  readonly optionalSub?: boolean;
  /** How many leading words stay ahead of the flags (default: 1 with a subcommand). */
  readonly lead?: number;
  /** Subcommands refused, with the reason. */
  readonly refusedSubs?: Readonly<Record<string, string>>;
  /** Whether this form reads stdin. */
  readonly stdin?: (parsed: Parsed) => boolean;
  /** Further checks: a refusal reason, or undefined. */
  readonly check?: (parsed: Parsed) => string | undefined;
  readonly files?: "upload" | "download" | "pdf" | "screenshot";
}

interface Parsed {
  readonly command: string;
  readonly options: ReadonlyArray<readonly [string, string | undefined]>;
  readonly positionals: readonly string[];
  readonly has: (flag: string) => boolean;
  readonly value: (flag: string) => string | undefined;
}

/** Per-command flags that work on every allowed command (output and input style only). */
const GLOBAL: Flags = {
  "--full": "bool",
  "--humanize": "bool",
  "--no-humanize": "bool",
  "--max-output": "value",
  "--no-auto-dialog": "bool",
  "--pin-tab": "bool",
  "--no-pin-tab": "bool",
  "--content-boundaries": "bool",
};

/** Flags only a batch line takes: over MCP a direct command refuses them as unknown. */
const BATCH_LINE: Flags = { "--no-changes": "bool", "--no-text": "bool" };

/**
 * Refused anywhere in a command, even as a word or a flag's value: they pick the session, the
 * namespace, the browser or Ardia's data, or load files. Matched by name, with or without =value.
 */
const FORBIDDEN_ANYWHERE: Readonly<Record<string, string>> = {
  "--session": "trustme gives each run its own browser session",
  "--namespace": "trustme gives each run its own browser session",
  "--data-dir": "trustme picks the browser",
  "--port": "trustme picks the browser",
  "--cdp": "trustme picks the browser",
  "--ws": "trustme picks the browser",
  "--socket": "trustme picks the browser",
  "--idle-timeout": "trustme ends the browser session when the run ends",
  "--screenshot-dir":
    "screenshots without a path come back as pictures; give a path in your folder to keep one",
  "--init-script": "init scripts from files aren't available; use addinitscript <js>",
  "--enable": "React DevTools isn't available",
  "--expect-loader": "that flag isn't available",
  "--no-content-boundaries": "page content stays inside its untrusted-content markers",
  "--debug": "that flag isn't available",
  "--show": "your tabs stay in the background, off the owner's screen",
};

/** Why a flag isn't available, when it's one an agent might reach for. */
const FLAG_REASONS: Readonly<Record<string, string>> = {
  "--out":
    "--out writes a file outside your folder. Read the output instead, or use screenshot, pdf or download with a path in your folder",
  "--with-screenshot": "take the picture with screenshot (and a path in your folder to keep it)",
  "--profile": "fill-otp takes the code itself",
  "--download": "use download <selector> <path in your folder> to save a download",
  "--headers": "use set headers <json>",
  "--json": "the text output is what you get",
  "--trace": "performance traces aren't available; use vitals",
  "--no-changes": "it works only on a batch line",
  "--no-text": "it works only on a batch line",
};

const REFUSED: Readonly<Record<string, string>> = {
  cdp: "Raw DevTools calls reach everything in the browser, so cdp isn't available.",
  cookies:
    "Cookies hold the owner's logins, so cookies isn't available. Read the page, or use storage local|session.",
  state: "Saving or loading browser state moves logins and files, so state isn't available.",
  clipboard:
    "The Mac's clipboard is the owner's, so clipboard isn't available. Use fill or keyboard inserttext.",
  stream: "Streaming the browser isn't available.",
  record: "Recording isn't available; take screenshots instead.",
  trace: "Traces write files outside your folder, so trace isn't available; use vitals.",
  profiler: "Profiles write files outside your folder, so profiler isn't available; use vitals.",
  perf: "Performance traces aren't available; use vitals.",
  diff: "diff reads files outside your folder; take two snapshots and compare them instead.",
  script:
    "script can run any command, so it isn't available. Use batch, with one command per line on stdin.",
  plugin: "Plugins install code into the browser, so plugin isn't available.",
  auth: "Saved logins aren't available to agents. Open the site's login page and ask the owner to sign in for you.",
  session: "trustme gives each run its own browser session, so session isn't available.",
  text: "text isn't a command of its own: use read for the page's text, or get text <selector>.",
  here: "here works in the owner's own tab, so it isn't available. open <url> loads a page in your own tab.",
  flow: "Saved flows are shared across the browser and may run in a tab that isn't yours, so flow isn't available. Use batch, with one command per line on stdin.",
  window:
    "window opens a window on the owner's screen, so it isn't available. tab new <url> opens another tab of your own.",
};

/** Ardia's command aliases. */
const ALIASES: Readonly<Record<string, string>> = {
  evaluate: "eval",
  js: "eval",
  exit: "close",
  quit: "close",
  goto: "open",
  navigate: "open",
  visit: "open",
  key: "press",
  refresh: "reload",
  scrollinto: "scrollintoview",
  shot: "screenshot",
  snap: "snapshot",
};

const S = { "-s": "--selector" } as const;
const none: SubSpec = {};
const subs = (...names: string[]) => Object.fromEntries(names.map((name) => [name, none]));

const SPECS: Readonly<Record<string, Spec>> = {
  // Reading pages.
  open: {
    flags: {
      "--read": "bool",
      "--capture-console": "bool",
      "--label": "value",
      "--here": "bool",
    },
  },
  read: {
    flags: {
      "--fast": "bool",
      "--outline": "bool",
      "--filter": "value",
      "--links": "value",
      "--selector": "value",
      "--stdin": "bool",
      "--limit": "value",
      "--timeout": "value",
      "--http": "bool",
      "--list": "bool",
      "--nav": "bool",
      "--scroll": "bool",
      "--match": "value",
      "--data": "bool",
      "--block": "value",
      "--fields": "value",
      "--where": "multi",
      "--llms": "value",
      "--require-md": "bool",
      "--raw": "bool",
    },
    aliases: S,
    stdin: (p) => p.has("--stdin") || p.positionals.includes("-"),
  },
  "read-urls": {
    flags: {
      "--selector": "value",
      "--concurrency": "value",
      "--timeout": "value",
      "--max-chars": "value",
    },
    aliases: S,
  },
  links: { flags: { "--limit": "value" } },
  snapshot: {
    flags: {
      "--interactive": "bool",
      "--compact": "bool",
      "--depth": "value",
      "--selector": "value",
      "--urls": "bool",
      "--cursor": "bool",
      "--diff": "bool",
      "--diff-new": "bool",
      "--all": "bool",
      "--no-modal-scope": "bool",
      "--tools": "bool",
    },
    aliases: {
      "-i": "--interactive",
      "-c": "--compact",
      "-d": "--depth",
      "-s": "--selector",
      "-u": "--urls",
      "-C": "--cursor",
    },
    subs: { find: none },
    optionalSub: true,
  },
  get: {
    flags: { "--selector": "value" },
    aliases: S,
    subs: subs(
      "text",
      "html",
      "value",
      "title",
      "url",
      "count",
      "box",
      "styles",
      "attr",
      "attribute",
    ),
  },
  is: {
    subs: subs(
      "visible",
      "hidden",
      "enabled",
      "disabled",
      "checked",
      "unchecked",
      "editable",
      "required",
    ),
  },
  form: { flags: { "--selector": "value", "--all": "bool" }, aliases: S },
  query: {
    flags: { "--fields": "multi", "--field": "multi", "--limit": "value", "--all": "bool" },
  },
  find: {
    flags: { "--name": "value", "--exact": "bool", "--partial": "bool", "--nth": "value" },
  },
  frame: {},
  // Acting on pages.
  click: {
    flags: {
      "--position": "value",
      "--new-tab": "bool",
      "--button": "value",
      "--touch": "bool",
      "--within": "value",
      "--selector": "value",
    },
    aliases: S,
  },
  dblclick: { flags: { "--position": "value", "--within": "value" } },
  type: { flags: { "--delay": "value" } },
  fill: { flags: { "--selector": "value" }, aliases: S },
  press: {},
  keydown: {},
  keyup: {},
  keyboard: { subs: subs("type", "inserttext") },
  hover: { flags: { "--position": "value", "--within": "value" } },
  focus: {},
  check: {},
  uncheck: {},
  select: {},
  drag: { flags: { "--before": "bool", "--after": "bool", "--synthetic": "bool" } },
  "edit-cell": { flags: { "--commit": "value", "--within": "value" } },
  "fill-otp": {
    flags: { "--within": "value" },
    check: (p) =>
      p.positionals.length === 1 ? undefined : "fill-otp takes the code: fill-otp <code>",
  },
  scroll: { flags: { "--selector": "value" }, aliases: S },
  scrollintoview: {},
  wait: {
    flags: {
      "--state": "value",
      "--text": "value",
      "--url": "value",
      "--load": "value",
      "--fn": "value",
      "--timeout": "value",
      "--isolated": "bool",
      "--main-world": "bool",
    },
    aliases: { "-f": "--fn", "-l": "--load", "-t": "--text", "-u": "--url" },
  },
  mouse: {
    subs: {
      click: { flags: { "--count": "value" } },
      dblclick: none,
      move: none,
      down: none,
      up: none,
      wheel: none,
    },
  },
  dialog: { subs: subs("status", "accept", "dismiss") },
  back: {},
  forward: {},
  reload: {},
  pushstate: {},
  tab: {
    flags: { "--label": "value" },
    subs: subs("list", "new", "close"),
    optionalSub: true,
    refusedSubs: {
      active:
        "tab active works in the owner's own tab, so it isn't available. Use your own tabs: open <url>, tab new <url>, tab list.",
    },
  },
  close: {
    check: (p) => (p.positionals.length === 0 ? undefined : "close takes no words"),
  },
  // Page tools and debugging.
  console: { flags: { "--clear": "bool" } },
  errors: { flags: { "--clear": "bool", "--uncaught": "bool" } },
  issues: { flags: { "--kind": "value", "--clear": "bool" } },
  styles: { flags: { "--property": "value", "--all": "bool" } },
  highlight: {},
  a11y: { flags: { "--tags": "value", "--selector": "value" } },
  vitals: {},
  react: {
    subs: {
      tree: none,
      inspect: none,
      renders: none,
      suspense: { flags: { "--only-dynamic": "bool" } },
    },
  },
  logpoint: {
    subs: {
      add: { flags: { "--condition": "value", "--column": "value" } },
      list: none,
      rm: none,
      clear: none,
      scripts: none,
    },
  },
  tools: {},
  tool: {
    flags: { "--yes": "bool", "--timeout": "value" },
    stdin: (p) => p.positionals[1] === "-",
  },
  addinitscript: { flags: { "--stdin": "bool" }, stdin: (p) => p.has("--stdin") },
  removeinitscript: {},
  eval: {
    flags: {
      "--timeout": "value",
      "--isolated": "bool",
      "--main-world": "bool",
      "--stdin": "bool",
      "--base64": "bool",
    },
    aliases: { "-b": "--base64" },
    stdin: (p) => p.has("--stdin"),
  },
  storage: { subs: subs("local", "session"), lead: 2 },
  network: {
    subs: {
      requests: {
        flags: {
          "--reload": "bool",
          "--filter": "value",
          "--type": "value",
          "--method": "value",
          "--status": "value",
          "--clear": "bool",
        },
      },
      request: none,
      route: {
        flags: {
          "--abort": "bool",
          "--body": "value",
          "--resource-type": "value",
          "--status": "value",
          "--content-type": "value",
        },
      },
      unroute: none,
    },
    refusedSubs: {
      har: "HAR files hold request details and are written outside your folder, so network har isn't available; use network requests.",
    },
  },
  set: {
    subs: subs("viewport", "device", "geo", "offline", "headers", "credentials", "media"),
    refusedSubs: {
      permission:
        "Granting a site permissions is the owner's call, so set permission isn't available.",
    },
  },
  notes: {
    flags: { "--tab": "value" },
    subs: subs("get", "list", "append"),
    refusedSubs: {
      set: "Only reading and appending site notes is available (notes get, list, append).",
      rm: "Only reading and appending site notes is available (notes get, list, append).",
      approve: "Only the owner approves site notes.",
    },
    stdin: (p) => p.positionals.includes("-"),
  },
  // Files, mediated through the agent folder (browser/files.ts).
  upload: {
    files: "upload",
    check: (p) =>
      p.positionals.length >= 2
        ? undefined
        : "upload takes a selector and files: upload <sel> <files...>",
  },
  download: {
    files: "download",
    check: (p) =>
      p.positionals.length === 2
        ? undefined
        : "download takes a selector and a path: download <sel> <path>",
  },
  pdf: {
    flags: { "--landscape": "bool", "--format": "value" },
    files: "pdf",
    check: (p) => (p.positionals.length === 1 ? undefined : "pdf takes a path: pdf <path>"),
  },
  screenshot: {
    flags: {
      "--out": "value",
      "--selector": "value",
      "--full": "bool",
      "--annotate": "bool",
      "--marks": "bool",
      "--scale": "value",
      "--region": "value",
      "--screenshot-format": "value",
      "--screenshot-quality": "value",
      "--if-changed": "bool",
      "--threshold": "value",
      "--with-snapshot": "bool",
    },
    aliases: { "-s": "--selector", "-f": "--full" },
    files: "screenshot",
  },
};

/** The commands the act tool takes (batch included), for its description and tests. */
export const ALLOWED_COMMANDS: readonly string[] = [...Object.keys(SPECS), "batch"].sort();
/** The commands refused outright. */
export const REFUSED_COMMANDS: readonly string[] = Object.keys(REFUSED).sort();

const MAX_WORDS = 256;
const MAX_TEXT = 1024 * 1024;
const MAX_LINES = 200;

const refuse = (reason: string): Verdict => ({ ok: false, reason });

/** A word Ardia's parser takes as a flag: "-x" or "--x", but not "-" or a negative number. */
export const flagLike = (word: string) =>
  word.startsWith("-") && word.length > 1 && !/^-\.?\p{Nd}/u.test(word);

const flagName = (word: string) =>
  word.startsWith("--") && word.includes("=") ? word.slice(0, word.indexOf("=")) : word;

/** The forbidden flag a word names, if any. */
function forbidden(words: readonly string[]): string | undefined {
  for (const word of words) {
    const name = flagName(word).toLowerCase();
    const reason = Object.hasOwn(FORBIDDEN_ANYWHERE, name) ? FORBIDDEN_ANYWHERE[name] : undefined;
    if (reason !== undefined) return "`" + name + "` isn't available: " + reason + ".";
  }
  return undefined;
}

type ParseResult = { readonly parsed: Parsed } | { readonly refusal: string };

/** Ardia's own parse (its I() in ardia 0.7.0): flags anywhere, "--" ends them, --x=v works. */
function parse(
  command: string,
  words: readonly string[],
  flags: Flags,
  aliases: Readonly<Record<string, string>>,
): ParseResult {
  const options: Array<readonly [string, string | undefined]> = [];
  const positionals: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!;
    if (word === "--") {
      positionals.push(...words.slice(i + 1));
      break;
    }
    const withValue = word.startsWith("--") && word.includes("=");
    const written = withValue ? word.slice(0, word.indexOf("=")) : word;
    const name = Object.hasOwn(aliases, written) ? aliases[written]! : written;
    const kind = Object.hasOwn(flags, name) ? flags[name] : undefined;
    if (kind !== undefined) {
      if (kind === "bool") {
        const value = withValue ? word.slice(word.indexOf("=") + 1).toLowerCase() : undefined;
        if (value !== undefined && !["true", "1", "yes", "on"].includes(value))
          return { refusal: name + " takes no value." };
        options.push([name, undefined]);
        continue;
      }
      let value: string | undefined;
      if (withValue) value = word.slice(word.indexOf("=") + 1);
      else {
        value = words[i + 1];
        i++;
      }
      if (value === undefined) return { refusal: name + " needs a value." };
      options.push([name, value]);
      continue;
    }
    if (flagLike(word)) {
      const why = Object.hasOwn(FLAG_REASONS, name) ? FLAG_REASONS[name] : undefined;
      return {
        refusal:
          "`" +
          name +
          "` isn't allowed with " +
          command +
          (why ? ": " + why + "." : ". Run " + command + " --help for its flags."),
      };
    }
    positionals.push(word);
  }
  return {
    parsed: {
      command,
      options,
      positionals,
      has: (flag) => options.some(([name]) => name === flag),
      value: (flag) => options.find(([name]) => name === flag)?.[1],
    },
  };
}

const optionWords = (options: Parsed["options"]) =>
  options.flatMap(([name, value]) => (value === undefined ? [name] : [name, value]));

/** Positional words, after "--" when one of them could pass for a flag. */
const tail = (words: readonly Arg[]): Arg[] =>
  words.some((word) => typeof word === "string" && flagLike(word)) ? ["--", ...words] : [...words];

/** Ardia's rule for a screenshot word that's a path: an image name, or a path that isn't a ref. */
const looksLikePath = (word: string) => {
  const lower = word.toLowerCase();
  return (
    lower.endsWith(".png") ||
    lower.endsWith(".jpg") ||
    lower.endsWith(".jpeg") ||
    (word.includes("/") && !word.startsWith("@"))
  );
};

const validPath = (path: string) =>
  path !== "" && !path.includes("\0") && !path.startsWith("~") && path.length <= 1024;
const PATH_REFUSED = "Give a path in your folder, for example files/report.pdf.";

/** The screenshot's element and path, as Ardia's own parse picks them. */
function screenshotTarget(p: Parsed): { selector?: string; path?: string } | string {
  let selector = p.value("--selector");
  let path = p.value("--out");
  if (selector !== undefined) {
    if (path !== undefined && p.positionals.length > 0) return "screenshot takes its path once.";
    if (p.positionals.length > 1) return "With --selector, screenshot takes one path.";
    const [only] = p.positionals;
    if (only !== undefined) {
      if (!looksLikePath(only)) return "Give the selector once.";
      path = only;
    }
    return { selector, ...(path === undefined ? {} : { path }) };
  }
  for (const word of p.positionals) {
    if (path === undefined && looksLikePath(word)) path = word;
    else if (selector === undefined) selector = word;
    else path = word;
  }
  return {
    ...(selector === undefined ? {} : { selector }),
    ...(path === undefined ? {} : { path }),
  };
}

/** The command's own name and spec, or why it's refused. */
function specOf(input: string): { command: string; spec: Spec } | string {
  const lowered = input.toLowerCase();
  const command = Object.hasOwn(ALIASES, lowered) ? ALIASES[lowered]! : lowered;
  // Only a batch's lines get here: a batch itself is checked by checkBatch.
  if (command === "batch") return "A batch can't hold another batch.";
  if (Object.hasOwn(REFUSED, command)) return REFUSED[command]!;
  const spec = Object.hasOwn(SPECS, command) ? SPECS[command] : undefined;
  if (spec === undefined)
    return (
      "`" +
      input +
      "` isn't a browser command trustme allows. Try open, snapshot -i, read, click, fill or batch."
    );
  return { command, spec };
}

/** The subcommand named by the first word, if any; or why it's refused. */
function subOf(command: string, spec: Spec, words: readonly string[]): { sub?: string } | string {
  if (!spec.subs && !spec.refusedSubs) return {};
  const first = words[0];
  const candidate = first !== undefined && !flagLike(first) ? first.toLowerCase() : undefined;
  if (candidate === undefined) {
    if (spec.subs && !spec.optionalSub)
      return command + " takes one of these first: " + Object.keys(spec.subs).join(", ") + ".";
    return {};
  }
  if (spec.refusedSubs && Object.hasOwn(spec.refusedSubs, candidate))
    return spec.refusedSubs[candidate]!;
  if (spec.subs && Object.hasOwn(spec.subs, candidate)) return { sub: candidate };
  if (spec.subs && !spec.optionalSub)
    return command + " takes one of these first: " + Object.keys(spec.subs).join(", ") + ".";
  return {};
}

/** The stdin Ardia gets: only where the command reads it, never inside a batch. */
function stdinOf(
  command: string,
  reads: boolean,
  stdin: string | undefined,
  inBatch: boolean,
): { stdin?: string } | string {
  const given = stdin !== undefined && stdin !== "";
  if (reads && inBatch)
    return "Inside a batch, " + command + " can't read stdin; give the text as a word.";
  if (reads && !given) return command + " reads stdin here; give it in stdin.";
  if (reads) return { stdin: stdin! };
  if (!given) return {};
  const hint = command === "eval" || command === "addinitscript" ? " (add --stdin)." : ".";
  return command + " doesn't read stdin here" + hint;
}

function uploadArgs(parsed: Parsed): Arg[] | string {
  const [selector, ...files] = parsed.positionals;
  if (files.some((file) => !validPath(file))) return PATH_REFUSED;
  return [
    ...optionWords(parsed.options),
    ...tail([selector!, ...files.map((upload) => ({ upload }))]),
  ];
}

function downloadArgs(parsed: Parsed): Arg[] | string {
  const [selector, path] = parsed.positionals;
  if (!validPath(path!)) return PATH_REFUSED;
  return [...optionWords(parsed.options), ...tail([selector!, { output: path! }])];
}

function pdfArgs(parsed: Parsed): Arg[] | string {
  const [path] = parsed.positionals;
  if (!validPath(path!)) return PATH_REFUSED;
  return [...optionWords(parsed.options), { output: path! }];
}

function screenshotArgs(parsed: Parsed): Arg[] | string {
  const target = screenshotTarget(parsed);
  if (typeof target === "string") return target;
  if (target.path !== undefined && !validPath(target.path)) return PATH_REFUSED;
  const rest = parsed.options.filter(([name]) => name !== "--out" && name !== "--selector");
  return [
    ...optionWords(rest),
    ...(target.selector === undefined ? [] : ["--selector", target.selector]),
    ...(target.path === undefined ? [] : ["--out", { output: target.path }]),
  ];
}

const FILE_ARGS: Record<NonNullable<Spec["files"]>, (parsed: Parsed) => Arg[] | string> = {
  upload: uploadArgs,
  download: downloadArgs,
  pdf: pdfArgs,
  screenshot: screenshotArgs,
};

/**
 * "tab" without a subcommand: the tab list, or a switch to one tab by its t-number (the only form
 * the session's tab list can vouch for), never inside a batch.
 */
function tabSwitchOf(parsed: Parsed, inBatch: boolean): { tabSwitch?: string } | string {
  const [target, ...rest] = parsed.positionals;
  if (target === undefined) return {};
  if (rest.length > 0 || !/^t\d{1,9}$/.test(target))
    return "Switch with the t-number of one of your own tabs from tab list, for example tab t2.";
  if (inBatch) return "Switch tabs on a call of its own (tab " + target + "), not inside a batch.";
  return { tabSwitch: target };
}

/** Refusals before the flags are parsed, and a command's own --help; undefined to go on. */
function earlyAnswer(
  command: string,
  words: readonly string[],
  stdin: string | undefined,
): { line: CheckedLine } | string | undefined {
  const bad = forbidden(words);
  if (bad) return bad;
  if (command === "close" && words.some((word) => flagName(word) === "--all"))
    return "close --all would close other runs' tabs too; close closes yours.";
  // A command's own help prints its grammar and does nothing else.
  if (words.length === 1 && (words[0] === "--help" || words[0] === "-h"))
    return stdin
      ? command + " --help doesn't read stdin."
      : { line: { command, args: ["--help"] } };
  return undefined;
}

/** The subcommand, the words kept ahead of the flags, and the parse of the rest. */
function parseLine(
  command: string,
  spec: Spec,
  words: readonly string[],
  inBatch: boolean,
): { parsed: Parsed; leadWords: readonly string[] } | string {
  const found = subOf(command, spec, words);
  if (typeof found === "string") return found;
  const subSpec = found.sub === undefined ? undefined : spec.subs?.[found.sub];
  const lead = found.sub === undefined ? 0 : (spec.lead ?? 1);
  const leadWords = words.slice(0, lead);
  if (leadWords.some(flagLike)) return command + "'s first words come before its flags.";
  const result = parse(
    command,
    words.slice(lead),
    { ...GLOBAL, ...(inBatch ? BATCH_LINE : {}), ...spec.flags, ...subSpec?.flags },
    { ...spec.aliases, ...subSpec?.aliases },
  );
  return "refusal" in result ? result.refusal : { parsed: result.parsed, leadWords };
}

/** The canonical words of one command, or why it's refused. */
function checkLine(
  input: string,
  words: readonly string[],
  stdin: string | undefined,
  inBatch: boolean,
): { line: CheckedLine; stdin?: string } | string {
  const resolved = specOf(input);
  if (typeof resolved === "string") return resolved;
  const { command, spec } = resolved;
  const early = earlyAnswer(command, words, stdin);
  if (early !== undefined) return early;
  const line = parseLine(command, spec, words, inBatch);
  if (typeof line === "string") return line;
  const { parsed, leadWords } = line;
  const check = spec.check?.(parsed);
  if (check) return check;
  const target = command === "tab" && leadWords.length === 0 ? tabSwitchOf(parsed, inBatch) : {};
  if (typeof target === "string") return target;
  const ownStdin = stdinOf(command, spec.stdin?.(parsed) ?? false, stdin, inBatch);
  if (typeof ownStdin === "string") return ownStdin;
  const args = spec.files
    ? FILE_ARGS[spec.files](parsed)
    : [...leadWords, ...optionWords(parsed.options), ...tail(parsed.positionals)];
  if (typeof args === "string") return args;
  return { line: { command, args, ...target }, ...ownStdin };
}

/** POSIX shell words (shlex, posix mode): quotes, backslashes; undefined when a quote is open. */
export function shellWords(line: string): string[] | undefined {
  const words: string[] = [];
  let word = "";
  let inWord = false;
  for (let i = 0; i < line.length;) {
    const c = line[i]!;
    if (c === " " || c === "\t" || c === "\r" || c === "\n") {
      if (inWord) words.push(word);
      word = "";
      inWord = false;
      i++;
      continue;
    }
    inWord = true;
    if (c === "'") {
      const end = line.indexOf("'", i + 1);
      if (end < 0) return undefined;
      word += line.slice(i + 1, end);
      i = end + 1;
    } else if (c === '"') {
      i++;
      let closed = false;
      while (i < line.length) {
        const d = line[i]!;
        if (d === '"') {
          closed = true;
          i++;
          break;
        }
        if (d === "\\" && (line[i + 1] === '"' || line[i + 1] === "\\")) {
          word += line[i + 1];
          i += 2;
          continue;
        }
        word += d;
        i++;
      }
      if (!closed) return undefined;
    } else if (c === "\\") {
      if (i + 1 >= line.length) return undefined;
      word += line[i + 1];
      i += 2;
    } else {
      word += c;
      i++;
    }
  }
  if (inWord) words.push(word);
  return words;
}

/** A batch line's words: a JSON array of strings, or shell words. */
function lineWords(line: string): string[] | string {
  if (line.startsWith("[")) {
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      return "isn't a JSON array of strings";
    }
    if (!Array.isArray(value) || value.length === 0 || !value.every((w) => typeof w === "string"))
      return "isn't a JSON array of strings";
    return value as string[];
  }
  const words = shellWords(line);
  if (words === undefined) return "has a quote that isn't closed";
  return words;
}

function checkBatch(words: readonly string[], stdin: string | undefined): Verdict {
  const bad = forbidden(words);
  if (bad) return refuse(bad);
  const result = parse("batch", words, { ...GLOBAL, "--bail": "bool" }, {});
  if ("refusal" in result) return refuse(result.refusal);
  const { parsed } = result;
  const hasStdin = stdin !== undefined && stdin !== "";
  if (parsed.positionals.length > 0 && hasStdin)
    return refuse("Give batch its lines as words or on stdin, not both.");
  const raw = parsed.positionals.length > 0 ? parsed.positionals : (stdin ?? "").split("\n");
  const lines: CheckedLine[] = [];
  for (const [index, text] of raw.entries()) {
    const line = text.trim();
    if (line === "" || line.startsWith("#")) continue;
    const shown = line.length > 60 ? line.slice(0, 57) + "..." : line;
    const at = "Line " + (index + 1) + " (" + shown + ")";
    const parsedLine = lineWords(line);
    if (typeof parsedLine === "string") return refuse(at + " " + parsedLine + ".");
    const [name, ...rest] = parsedLine;
    if (name === undefined || name === "") return refuse(at + " has no command.");
    const checked = checkLine(name, rest, undefined, true);
    if (typeof checked === "string") return refuse(at + ": " + checked);
    lines.push(checked.line);
    if (lines.length > MAX_LINES) return refuse("A batch takes at most " + MAX_LINES + " lines.");
  }
  if (lines.length === 0) return refuse("batch needs at least one command, one per line on stdin.");
  return { ok: true, checked: { command: "batch", args: optionWords(parsed.options), lines } };
}

/**
 * Check one act call. "command" may hold the command's first words too, split on whitespace as
 * Ardia's own browser_act does ("snapshot -i"); words with spaces go in args.
 */
export function checkCommand(
  command: string,
  args: readonly string[] = [],
  stdin?: string,
): Verdict {
  const [name, ...first] = command.trim().split(/\s+/);
  if (name === undefined || name === "")
    return refuse("Name a command, for example open, snapshot or click.");
  const words = [...first, ...args];
  if (words.length > MAX_WORDS)
    return refuse("At most " + MAX_WORDS + " words; use batch for long work.");
  if (words.some((word) => word.includes("\0")) || stdin?.includes("\0"))
    return refuse("Words can't hold NUL characters.");
  const size = words.reduce((total, word) => total + word.length, stdin?.length ?? 0);
  if (size > MAX_TEXT) return refuse("That's too much text for one call.");
  if (/^batch$/i.test(name)) return checkBatch(words, stdin);
  const checked = checkLine(name, words, stdin, false);
  if (typeof checked === "string") return refuse(checked);
  return {
    ok: true,
    checked: { ...checked.line, ...(checked.stdin === undefined ? {} : { stdin: checked.stdin }) },
  };
}

export const isUpload = (arg: Arg): arg is UploadArg => typeof arg === "object" && "upload" in arg;

/** Every file placeholder of a checked call, in order. */
export function filesOf(checked: Checked): Array<UploadArg | OutputArg> {
  const lines = checked.lines ?? [checked];
  return lines.flatMap((line) =>
    line.args.filter((arg): arg is UploadArg | OutputArg => typeof arg !== "string"),
  );
}

/** The words Ardia gets, with each file placeholder replaced by its private path. */
export function render(
  checked: Checked,
  resolve: (arg: UploadArg | OutputArg) => string,
): { command: string; args: string[]; stdin?: string } {
  const words = (args: readonly Arg[]) =>
    args.map((arg) => (typeof arg === "string" ? arg : resolve(arg)));
  if (checked.lines)
    return {
      command: checked.command,
      args: words(checked.args),
      stdin:
        checked.lines
          .map((line) => JSON.stringify([line.command, ...words(line.args)]))
          .join("\n") + "\n",
    };
  return {
    command: checked.command,
    args: words(checked.args),
    ...(checked.stdin === undefined ? {} : { stdin: checked.stdin }),
  };
}
