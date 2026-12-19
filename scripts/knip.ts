// `bun run knip`: knip over the root workspaces and, when `nsh check` has generated its types, the NSH app.
//
// The app (packages/app) is not a root workspace. knip resolves its `nsh` imports through the generated
// .nsh/tsconfig.json, and without it every import reads as an unlisted dependency (440 of them on a fresh tree).
// A host without NSH, or a clone that never ran `nsh check`, gets the root workspaces only, with a line saying
// so; the gate's install phase generates the types wherever NSH is installed (docs/testing.md#ci).
import { join, resolve } from "node:path";

export const APP = "packages/app";

interface KnipConfig {
  ignore?: string[];
  ignoreBinaries?: string[];
  workspaces?: Record<string, unknown>;
}

function isStrings(value: unknown) {
  return value === undefined || (Array.isArray(value) && value.every((v) => typeof v === "string"));
}

function isKnipConfig(value: unknown): value is KnipConfig {
  if (typeof value !== "object" || value === null) return false;
  const workspaces = Reflect.get(value, "workspaces");
  return (
    isStrings(Reflect.get(value, "ignore")) &&
    isStrings(Reflect.get(value, "ignoreBinaries")) &&
    (workspaces === undefined || (typeof workspaces === "object" && workspaces !== null))
  );
}

/**
 * knip.json (JSONC) as it should be read: with the app's generated types missing, the app left out. Its workspace
 * goes, and its folder is ignored (the root workspace's `**\/*.test.ts` entries would otherwise read it as part of
 * the root); `nsh`, which only the app's scripts call, leaves ignoreBinaries (knip reports an unused entry).
 */
export function configFor(text: string, appHasTypes: boolean) {
  const config = Bun.JSONC.parse(text);
  if (!isKnipConfig(config) || appHasTypes || !config.workspaces?.[APP]) return undefined;
  const { [APP]: _app, ...workspaces } = config.workspaces;
  return {
    ...config,
    ignore: [...(config.ignore ?? []), `${APP}/**`],
    ignoreBinaries: config.ignoreBinaries?.filter((name) => name !== "nsh"),
    workspaces,
  };
}

if (import.meta.main) {
  const root = resolve(import.meta.dirname, "..");
  const args = ["--reporter", "symbols", ...process.argv.slice(2)];
  const typesPath = join(root, APP, ".nsh/tsconfig.json");
  const config = configFor(
    await Bun.file(join(root, "knip.json")).text(),
    await Bun.file(typesPath).exists(),
  );
  if (config) {
    const path = join(root, "node_modules/.cache/knip-without-app.json");
    await Bun.write(path, JSON.stringify(config));
    args.push("--config", path);
    console.log(
      `knip: ${APP} skipped, there is no ${APP}/.nsh/tsconfig.json (run \`nsh check\` there to include it)`,
    );
  }
  const proc = Bun.spawn([join(root, "node_modules/.bin/knip"), ...args], {
    cwd: root,
    stdout: "inherit",
    stderr: "inherit",
  });
  process.exit(await proc.exited);
}
