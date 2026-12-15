import { describe, expect, test } from "bun:test";
import { createExternalProcessEnv } from "./hoorse-env.js";

describe("hoorse env contract", () => {
  const baseEnv = {
    NODE_ENV: "development",
    PATH: "/usr/bin",
    HOORSE_AGENT_ID: "agent-123",
    HOORSE_NODE_ENV: "production",
  };

  test("builds external process env by scrubbing runtime control vars after overlays", () => {
    const env = createExternalProcessEnv(baseEnv, {
      EXTRA_VALUE: "from-overlay",
      HOORSE_NODE_ENV: "test",
      PATH: "/custom/bin",
    });

    expect(env.HOORSE_NODE_ENV).toBeUndefined();
    expect(env.NODE_ENV).toBe("development");
    expect(env.HOORSE_AGENT_ID).toBe("agent-123");
    expect(env.PATH).toBe("/custom/bin");
  });

  test("applies non-control overlays to external process env", () => {
    const env = createExternalProcessEnv(baseEnv, { PATH: "/custom/bin" }, { CUSTOM: "value" });

    expect(env.CUSTOM).toBe("value");
    expect(env.NODE_ENV).toBe("development");
    expect(env.PATH).toBe("/custom/bin");
  });
});
