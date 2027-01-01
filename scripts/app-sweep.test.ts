import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { sweepCommand, sweepHost } from "./app-sweep";

describe("the app sweep on another Mac", () => {
  test("the other Mac gets the gate's tools and its own folder of shared results", () => {
    const env = {
      PATH: `/shim:${homedir()}/.cache/hoorse/tools/bun-1.5.0:${homedir()}/.cache/hoorse/tools/node-v22/bin:/usr/bin`,
      HOORSE_CI_SHA: "abc",
      HOORSE_TEST_RESULTS_REMOTE: "mac2:/Volumes/x/results",
    };
    const command = sweepCommand("mac2", ".nsh/r.json", env);
    expect(command).toContain(
      'PATH="$HOME/.cache/hoorse/tools/bun-1.5.0:$HOME/.cache/hoorse/tools/node-v22/bin:$PATH"',
    );
    expect(command).toContain('HOORSE_CI_SHA="abc"');
    expect(command).toContain('HOORSE_TEST_RESULTS_SHARED="/Volumes/x/results"');
    expect(command).not.toContain("NO_CACHE");
    expect(sweepCommand("mac3", ".nsh/r.json", env)).not.toContain("RESULTS_SHARED");
  });

  test("it is used only while rb.sh has a slot there", () => {
    const dir = fs.mkdtempSync(join(tmpdir(), "app-sweep-"));
    try {
      const tree = join(dir, "gate");
      fs.mkdirSync(join(dir, "gate-sweep"));
      const rb = join(dir, "rb.sh");
      const plan = (line: string) =>
        fs.writeFileSync(rb, `#!/bin/sh\n[ "$RB_PLAN" = 2 ] && echo "${line}"\n`, { mode: 0o755 });
      const env = { PATH: process.env.PATH, RB_SH: rb, HOORSE_APP_SWEEP_HOST: "mac2" };
      plan("mac2 ok=1 slot=7 warm=1");
      expect(sweepHost(tree, env)).toBe("mac2");
      plan("mac2 ok=0 slot=- warm=1");
      expect(sweepHost(tree, env)).toBeUndefined();
      expect(sweepHost(tree, { ...env, HOORSE_APP_SWEEP_HOST: undefined })).toBeUndefined();
      expect(sweepHost(tree, { ...env, RB_SH: join(dir, "none") })).toBeUndefined();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
