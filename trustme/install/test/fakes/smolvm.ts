// A fake smolvm for the install tests: it records each call's arguments with the state folder and home it got, and
// fails the way an unreachable registry does when given a failure text.
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface FakeSmolvm {
  path: string;
  /** One line per call: "<arguments> | <SMOLVM_DATA_DIR> | <HOME>". */
  calls(): string[];
}

export function fakeSmolvm(dir: string, failure?: string): FakeSmolvm {
  const path = join(dir, "fake-smolvm");
  const log = `${path}.calls`;
  const fail = failure ? [`echo '${failure}' >&2`, "exit 1"] : [];
  writeFileSync(
    path,
    ["#!/bin/sh", `echo "$* | $SMOLVM_DATA_DIR | $HOME" >> '${log}'`, ...fail].join("\n") + "\n",
  );
  chmodSync(path, 0o755);
  return {
    path,
    calls: () => (existsSync(log) ? readFileSync(log, "utf8").trimEnd().split("\n") : []),
  };
}
