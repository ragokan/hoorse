import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadDevicesEnv } from "./devices-env";
import { removeAfter } from "../test-utils/remove-after";

describe("devices.env", () => {
  test("fills unset variables and keeps the environment's own", () => {
    const dir = fs.mkdtempSync(join(tmpdir(), "devices-env-"));
    using _removal = removeAfter(dir);
    const file = join(dir, "devices.env");
    fs.writeFileSync(
      file,
      '# private\nRB_SH=/x/rb.sh\nexport HOORSE_DEVCACHE="/Volumes/cache"\nKEEP=from-file\n',
    );
    const env: NodeJS.ProcessEnv = { KEEP: "from-env" };
    loadDevicesEnv(env, file);
    expect(env).toEqual({
      KEEP: "from-env",
      RB_SH: "/x/rb.sh",
      HOORSE_DEVCACHE: "/Volumes/cache",
    });
  });

  test("a missing file changes nothing", () => {
    const env: NodeJS.ProcessEnv = { A: "1" };
    loadDevicesEnv(env, join(tmpdir(), "no-such-devices-env", "devices.env"));
    expect(env).toEqual({ A: "1" });
  });
});
