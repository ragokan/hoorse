import { rmSync } from "node:fs";
import { dirname, resolve } from "node:path";

const repoRoot = resolve(dirname(Bun.fileURLToPath(import.meta.url)), "..");
const packageRoot = resolve(process.cwd());
const distPath = resolve(packageRoot, "dist");

if (packageRoot === repoRoot) {
  throw new Error("Refusing to clean dist from the repository root");
}

rmSync(distPath, { recursive: true, force: true });
