import { expect, test } from "bun:test";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { reach } from "./ci-reach";

function tree(files: Record<string, string>) {
  const root = fs.mkdtempSync(join(tmpdir(), "ci-reach-"));
  for (const [path, text] of Object.entries(files)) {
    fs.mkdirSync(dirname(join(root, path)), { recursive: true });
    fs.writeFileSync(join(root, path), text);
  }
  return root;
}

test("reach follows relative paths to tracked files, transitively", () => {
  const files = {
    "packages/server/e2e/support/fixture.ts": `import { route } from "../../src/utils/routes.js";
const data = new URL("../../../../test-utils/fixtures/data.json", import.meta.url);
import "./untracked";`,
    "packages/server/e2e/support/untracked.ts": 'import "../../src/never.ts";',
    "packages/server/src/utils/routes.ts": 'import { trim } from "./trim";',
    "packages/server/src/utils/trim.tsx": 'export { log } from "../log";',
    "packages/server/src/log/index.ts": 'import "../config";',
    "packages/server/src/config.ts": 'import "@hoorse/protocol/messages";',
    "packages/server/src/never.ts": "",
    "test-utils/fixtures/data.json": "{}",
  };
  const root = tree(files);
  const tracked = new Set(Object.keys(files).filter((path) => !path.includes("untracked")));
  const seeds = ["packages/server/e2e/support/fixture.ts"];
  expect([...reach(root, tracked, seeds)].toSorted()).toEqual([
    "packages/server/src/config.ts",
    "packages/server/src/log/index.ts",
    "packages/server/src/utils/routes.ts",
    "packages/server/src/utils/trim.tsx",
    "test-utils/fixtures/data.json",
  ]);
  fs.rmSync(root, { recursive: true });
});
