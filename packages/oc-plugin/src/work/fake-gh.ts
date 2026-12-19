import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { shellQuote } from "../shared/shell-quote";

export interface FakeGhReply {
  stdout?: string;
  stderr?: string;
  code?: number;
  delayMs?: number;
  /** Answers only a call whose arguments contain this text; see `installFakeGh`. */
  when?: string;
}

export interface FakeGh {
  /** The folder holding the fake `gh` executable. */
  path: string;
  env: { PATH: string };
  /** Every `gh` invocation's arguments, in order. */
  calls(): string[][];
}

/**
 * Write an executable `gh` into `dir` for tests. The longest key (joined args) that is a prefix of the
 * call's joined args answers it; an unmatched call exits 1 with a note on stderr. A key can hold
 * several replies, and the first whose `when` text the call contains (or has none) answers.
 * Calls are recorded.
 */
export function installFakeGh(
  dir: string,
  script: Record<string, FakeGhReply | FakeGhReply[]>,
): FakeGh {
  mkdirSync(dir, { recursive: true });
  const callsFile = join(dir, ".fake-gh-calls.jsonl");
  rmSync(callsFile, { force: true });
  const scriptFile = join(dir, ".fake-gh.mjs");
  writeFileSync(
    scriptFile,
    [
      "import { appendFileSync } from 'node:fs';",
      `const replies = ${JSON.stringify(script)};`,
      `const callsFile = ${JSON.stringify(callsFile)};`,
      "const args = process.argv.slice(2);",
      "const joined = args.join(' ');",
      "appendFileSync(callsFile, JSON.stringify(args) + '\\n');",
      "let best = null;",
      "for (const key of Object.keys(replies)) {",
      "  if (joined === key || joined.startsWith(key + ' ') || joined.startsWith(key)) {",
      "    if (best === null || key.length > best.length) best = key;",
      "  }",
      "}",
      "if (best === null) {",
      "  process.stderr.write('fake gh: no script for ' + JSON.stringify(joined) + '\\n');",
      "  process.exit(1);",
      "}",
      "const candidates = [].concat(replies[best]);",
      "const reply = candidates.find((one) => !one.when || joined.includes(one.when)) ?? candidates.at(-1);",
      "if (reply.delayMs) await Bun.sleep(reply.delayMs);",
      "if (reply.stdout) process.stdout.write(reply.stdout);",
      "if (reply.stderr) process.stderr.write(reply.stderr);",
      "process.exit(reply.code ?? 0);",
      "",
    ].join("\n"),
  );
  return { ...writeGhShim(dir, scriptFile), calls: () => readGhCalls(callsFile) };
}

/** The executable `gh` of a fake: it runs `scriptFile` under this Bun with `args`, then the call's own arguments. */
export function writeGhShim(dir: string, scriptFile: string, args: readonly string[] = []) {
  const gh = join(dir, "gh");
  const words = [process.execPath, scriptFile, ...args].map(shellQuote).join(" ");
  writeFileSync(gh, `#!/bin/sh\nexec ${words} "$@"\n`);
  chmodSync(gh, 0o755);
  return { path: dir, env: { PATH: `${dir}:${process.env.PATH ?? ""}` } };
}

/** The arguments of every call a fake `gh` recorded, in order; none before the first call. */
export function readGhCalls(callsFile: string): string[][] {
  try {
    return readFileSync(callsFile, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line): string[] => {
        const args: unknown = JSON.parse(line);
        if (!Array.isArray(args) || !args.every((arg) => typeof arg === "string"))
          throw new TypeError("A recorded gh call is not a list of arguments");
        return args;
      });
  } catch {
    return [];
  }
}
