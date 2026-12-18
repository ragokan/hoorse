// Preflight for package scripts that call a Bun 1.5 builtin: `bun scripts/require-bun.ts 1.5 && bun lint ...`.
// Under Bun 1.4, `bun lint` resolves to the package's own `lint` script and recurses until the machine
// runs out of processes, so a script that needs the builtin stops here with one line instead.
const minimum = process.argv[2] ?? "";
if (!/^\d+(\.\d+)*$/.test(minimum)) {
  console.error("usage: bun scripts/require-bun.ts <minimum version, such as 1.5>");
  process.exit(2);
}
const parts = (version: string) => version.split(".").map((part) => Number.parseInt(part, 10) || 0);
const have = parts(Bun.version);
const need = parts(minimum);
const differs = need.findIndex((part, index) => (have[index] ?? 0) !== part);
if (differs !== -1 && (have[differs] ?? 0) < need[differs]!) {
  console.error(
    `needs Bun ${minimum} (this is ${Bun.version}): the repo runs the latest Bun canary (bun upgrade --canary): put it first on PATH, see docs/development.md#prerequisites`,
  );
  process.exit(1);
}
