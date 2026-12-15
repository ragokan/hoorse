import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

function seedDevConfig({ source, target, reset }) {
  if (source === target) {
    console.log("  Seed:    skipped (source is target)");
    return;
  }
  let occupied = false;
  try {
    occupied = readdirSync(target).length > 0;
  } catch {}
  if (reset) rmSync(target, { recursive: true, force: true });
  else if (occupied) {
    console.log(`  Seed:    skipped (${target} already has data)`);
    return;
  }
  mkdirSync(target, { recursive: true });
  console.log(`  Seed:    copying configuration from ${source}`);
  const config = join(source, "config.json");
  if (existsSync(config)) copyFileSync(config, join(target, "config.json"));
  console.log(`  Seed:    copied configuration from ${source}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  seedDevConfig({
    source: process.argv[2],
    target: process.argv[3],
    reset: process.argv[4] === "1",
  });
}
