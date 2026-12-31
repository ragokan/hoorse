import { afterEach } from "bun:test";
import { rm } from "node:fs/promises";
import { improvedPlugin } from "../../test-utils/fixtures";
import { startOpenCode, type OpenCodeService } from "../../test-utils/opencode";
import { startFakeModel } from "../../test-utils/opencode-model";
import { fixtureRoot } from "./repo-fixtures";

const cleanups: (() => Promise<unknown>)[] = [];

/** Registers the file's cleanup: what a test started stops after it, newest first. */
export function stopAfterEach() {
  afterEach(async () => {
    while (cleanups.length) await cleanups.pop()!();
  });
  return { cleanups, scratch, serviceWith };
}

async function scratch(prefix: string) {
  const root = await fixtureRoot(prefix);
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  return root;
}

/** An OpenCode with only this plugin and `env` set, for the cases that choose the `gh` it finds. */
async function serviceWith(
  env: Record<string, string>,
  options?: Record<string, string>,
): Promise<OpenCodeService> {
  const model = startFakeModel({ turns: [{ text: "ok" }] });
  cleanups.push(() => model.stop());
  const service = await startOpenCode({
    config: model.config,
    plugins: [options ? { package: improvedPlugin, options } : improvedPlugin],
    plain: { env },
  });
  cleanups.push(() => service.stop());
  return service;
}
