const valueFlags = new Set(["--log-level", "--server", "--session", "-s", "--prompt"]);
const switchFlags = new Set([
  "--print-logs",
  "--wizard",
  "--standalone",
  "--auto",
  "--continue",
  "-c",
]);
const nonOwnerCommands = new Set([
  "upgrade",
  "update",
  "uninstall",
  "acp",
  "api",
  "debug",
  "auth",
  "mcp",
  "plugin",
  "models",
  "stats",
  "export",
  "import",
  "run",
  "attach",
]);
export type ServiceRole = "owner" | "non-owner" | "unclassified";

// OpenCode 2.4.1 declares `stdio` as an Effect CLI boolean. Its server plugin context does not
// expose the parsed mode. Match that flag's case-sensitive literals, including split values.
function cliBoolean(value: string | undefined): boolean | undefined {
  switch (value) {
    case "true":
    case "1":
    case "y":
    case "yes":
    case "on":
      return true;
    case "false":
    case "0":
    case "n":
    case "no":
    case "off":
      return false;
  }
  return undefined;
}

function serveRole(args: readonly string[]): ServiceRole {
  let stdio: boolean | undefined;
  for (let index = 0; index < args.length; index++) {
    const token = args[index];
    if (token === "--") break;
    const equals = token.indexOf("=");
    const flag = equals === -1 ? token : token.slice(0, equals);
    if (flag !== "--stdio" && flag !== "--no-stdio") continue;
    if (stdio !== undefined) return "unclassified";
    const next = cliBoolean(args[index + 1]);
    if (flag === "--no-stdio") {
      if (equals !== -1 || next !== undefined) return "unclassified";
      stdio = false;
    } else if (equals === -1) {
      stdio = next ?? true;
      if (next !== undefined) index++;
    } else {
      stdio = cliBoolean(token.slice(equals + 1));
      if (stdio === undefined) return "unclassified";
    }
  }
  return stdio ? "non-owner" : "owner";
}

/** Standalone commands load plugins in a serve --stdio child, not a persistent server. */
export function serviceRole(argv: readonly string[]): ServiceRole {
  for (let index = 2; index < argv.length; index++) {
    const token = argv[index];
    if (token === "serve") return serveRole(argv.slice(index + 1));
    if (["--help", "-h", "--version", "-v", "--completions", "--"].includes(token))
      return "non-owner";
    if (!token.startsWith("-"))
      return nonOwnerCommands.has(token) || token.includes("/") || token === "."
        ? "non-owner"
        : "unclassified";
    const flag = token.split("=", 1)[0];
    if (valueFlags.has(flag)) {
      if (!token.includes("=")) {
        const value = argv[++index];
        if (!value || value.startsWith("-")) return "unclassified";
      }
    } else if (!switchFlags.has(flag) && !/^--[^=]+=/.test(token)) {
      // An unknown split flag may consume the next token; an inline value cannot.
      return "unclassified";
    }
  }
  return "non-owner";
}
