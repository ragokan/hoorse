// usage: bun src/golden/capture.ts [probe ...]
// Record each probe's outcomes. Run only against the parsers the goldens describe.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { outcome } from "./probe";
import { probes } from "./probes";

export async function record(name: string) {
  const probe = probes[name]!;
  const outcomes: string[] = [];
  const cases: Array<[string, number]> = [];
  for (const [label, input] of probe.cases()) {
    const result = await outcome(() => probe.run(input));
    let index = outcomes.indexOf(result);
    if (index === -1) index = outcomes.push(result) - 1;
    cases.push([label, index]);
  }
  return { outcomes, cases };
}

/** One outcome and one case per line, so a changed outcome reads as a one-line diff. */
function serialize(golden: Awaited<ReturnType<typeof record>>) {
  const lines = (rows: unknown[]) => rows.map((row) => "    " + JSON.stringify(row)).join(",\n");
  return `{\n  "outcomes": [\n${lines(golden.outcomes)}\n  ],\n  "cases": [\n${lines(golden.cases)}\n  ]\n}\n`;
}

if (import.meta.main) {
  for (const name of process.argv.length > 2 ? process.argv.slice(2) : Object.keys(probes)) {
    const golden = await record(name);
    writeFileSync(join(import.meta.dir, "data", `${name}.json`), serialize(golden));
    console.log(`${name}: ${golden.cases.length} cases, ${golden.outcomes.length} outcomes`);
  }
  // Probes that serve replies leave a listener open.
  process.exit(0);
}
