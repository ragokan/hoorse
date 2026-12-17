import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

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
      "if (reply.delayMs) await new Promise((resolve) => setTimeout(resolve, reply.delayMs));",
      "if (reply.stdout) process.stdout.write(reply.stdout);",
      "if (reply.stderr) process.stderr.write(reply.stderr);",
      "process.exit(reply.code ?? 0);",
      "",
    ].join("\n"),
  );
  const gh = join(dir, "gh");
  writeFileSync(
    gh,
    `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(scriptFile)} "$@"\n`,
  );
  chmodSync(gh, 0o755);
  return {
    path: dir,
    env: { PATH: `${dir}:${process.env.PATH ?? ""}` },
    calls() {
      try {
        return readFileSync(callsFile, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as string[]);
      } catch {
        return [];
      }
    },
  };
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}
