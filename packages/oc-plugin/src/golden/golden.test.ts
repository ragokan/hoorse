import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { record } from "./capture";
import { probes } from "./probes";

interface Golden {
  outcomes: string[];
  cases: Array<[string, number]>;
}
const expand = (golden: Golden) =>
  golden.cases.map(([label, index]) => `${label} => ${golden.outcomes[index]}`);

for (const name of Object.keys(probes))
  test(`${name} keeps the outcomes recorded from the hand-written parsers`, async () => {
    const recorded: Golden = JSON.parse(
      readFileSync(join(import.meta.dir, "data", `${name}.json`), "utf8"),
    );
    expect(expand(await record(name))).toEqual(expand(recorded));
  });
