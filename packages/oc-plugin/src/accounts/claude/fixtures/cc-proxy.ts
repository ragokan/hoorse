import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const argv = process.argv.slice(2);
appendFileSync(
  process.env.S1_LOG! + ".proxy",
  JSON.stringify({
    pid: process.pid,
    argv,
    apiKey: process.env.ANTHROPIC_API_KEY,
    baseURL: process.env.ANTHROPIC_BASE_URL,
    home: process.env.CLAUDE_CONFIG_DIR,
    secureHome: process.env.CLAUDE_SECURESTORAGE_CONFIG_DIR,
    mode: readFileSync(process.env.S1_PROXY_STATE!, "utf8"),
  }) + "\n",
);
if (argv[0] !== "run" || !argv.includes("--")) throw new Error("Invalid fake cc-proxy invocation");
if (process.env.S1_PROBE_GATE && !argv.includes("--session")) {
  while (readFileSync(process.env.S1_PROBE_GATE, "utf8") === "hold") await Bun.sleep(25);
}
// Fails the next model probes (launches without a session) while S1_FAIL_PROBES counts down.
const failures = process.env.S1_FAIL_PROBES;
if (failures && !argv.includes("--session")) {
  const left = Number(readFileSync(failures, "utf8").trim() || "0");
  if (left > 0) {
    writeFileSync(failures, String(left - 1));
    throw new Error("Fake cc-proxy probe failure");
  }
}
const env = {
  ...process.env,
  CLAUDE_CONFIG_DIR: process.env.S1_HOME!,
  CLAUDE_SECURESTORAGE_CONFIG_DIR: process.env.S1_HOME!,
};
// Like `cc-proxy run`, merge the models.json list into an SDK launch's --settings.
const claude = argv.slice(argv.indexOf("--") + 1);
const models = process.env.S1_MODELS;
const input = claude[claude.indexOf("--input-format") + 1];
if (models && claude.includes("--input-format") && input === "stream-json") {
  const options = JSON.parse(readFileSync(models, "utf8")).list;
  const index = claude.indexOf("--settings");
  const settings = index < 0 ? {} : JSON.parse(claude[index + 1]!);
  const merged = JSON.stringify({
    ...settings,
    modelPicker: { ...settings.modelPicker, options, replaceBuiltInOptions: true },
  });
  if (index < 0) claude.unshift("--settings", merged);
  else claude[index + 1] = merged;
}
if (!process.execve) throw new Error("execve required");
process.execve(
  process.execPath,
  [process.execPath, join(import.meta.dir, "../fake-claude.ts"), ...claude],
  env,
);
