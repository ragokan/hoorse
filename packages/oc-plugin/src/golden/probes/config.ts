import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseConfig } from "../../config/file";
import { readSettings } from "../../config/read";
import { writeSettings } from "../../config/write";
import { mutations, roots, values } from "cc-proxy/testing/golden";
import { memoryContext } from "../../runtime/fixtures/storage";
import { outcome, type Probe } from "../probe";

const request = { expectedRevision: "rev", edit: { op: "mcp.remove", name: "absent" } };
const deny = new Proxy(memoryContext(), {
  get() {
    throw new Error("reached");
  },
});

export const configProbes: Record<string, Probe> = {
  "config.parse": {
    cases: () => [
      ...values(
        "text",
        "",
        [],
        [
          "",
          "   ",
          "{}",
          '{"a":1,}',
          '// c\n{"a": [1,2,],}',
          "[]",
          "1",
          "null",
          '"x"',
          "{",
          '{"a":1} x',
          "{'a':1}",
        ],
      ),
    ],
    run: parseConfig,
  },
  "config.write.request": {
    cases: () => [
      ...mutations("request", request, 4, "none"),
      ...roots,
      // A missing file's revision is "": the only expectedRevision that reaches the write.
      ...values("request", request, ["expectedRevision"], [""]),
    ],
    run: async (input) => {
      const previous = process.env.XDG_CONFIG_HOME;
      const home = mkdtempSync(join(tmpdir(), "oci-golden-"));
      process.env.XDG_CONFIG_HOME = home;
      try {
        // The write is done; the fake context cannot reload native config, which is where it throws.
        const ctx = memoryContext();
        const reload = new Error("Native reload unreachable");
        Object.defineProperty(ctx, "location", {
          get() {
            throw reload;
          },
        });
        return await writeSettings(ctx, input, async () => {}).catch((error) => {
          if (error === reload) return "accepted, native reload unreachable";
          throw error;
        });
      } finally {
        if (previous === undefined) delete process.env.XDG_CONFIG_HOME;
        else process.env.XDG_CONFIG_HOME = previous;
        rmSync(home, { recursive: true, force: true });
      }
    },
  },
  "config.read.request": {
    cases: () => [
      ...mutations("request", { directory: "/tmp/oci-golden-none" }),
      ...roots,
      ...values("request", {}, ["directory"], ["relative/dir", "/abs", "", undefined]),
    ],
    run: (input) => outcome(() => readSettings(deny, input)),
  },
};
