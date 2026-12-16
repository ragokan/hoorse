// The web shell's saved host: who is signed in is known before the first frame, so what the browser kept for
// anyone else is gone before it can show.
import { expect, test } from "nsh/test";
import { createCore } from "../../core/core";
import { memoryTailStorage } from "../../core/cache/tail-storage";
import { until } from "../../core/ext/test-support";
import { adoptBootstrap } from "./host";
import type { TrustmeBootstrap } from "./bootstrap";

const bootstrap = (id: string, name: string): TrustmeBootstrap => ({
  serverId: "srv_household",
  e2eePublicKey: "unused: the bootstrap is given, not parsed",
  daemonVersion: "1.0.0",
  me: { id, name, seesAll: false },
});

test("adopting the bootstrap of another person drops what the browser kept for the last one", async () => {
  const storage = memoryTailStorage();
  const core = createCore({ autoConnect: false, includeLocal: false, persist: false, tails: { storage } });
  try {
    const options = { pageUrl: "https://trustme.example/" };
    await adoptBootstrap(core, { ...options, bootstrap: bootstrap("alex", "Alex") });
    const host = core.hosts()[0]!;
    host.keep("trustme-agents", ["Harbor Assistant"]);
    await until(() => storage.values.has(`opencode-kept:${host.id}:trustme-agents`), "alex's kept agents");
    expect(await host.kept("trustme-agents")).toEqual(["Harbor Assistant"]);

    // The same person comes back: what was kept is theirs.
    await adoptBootstrap(core, { ...options, bootstrap: bootstrap("alex", "Alex") });
    expect(await host.kept("trustme-agents")).toEqual(["Harbor Assistant"]);

    // Robin signs in on this browser: alex's value is never returned, and is removed.
    await adoptBootstrap(core, { ...options, bootstrap: bootstrap("robin", "Robin") });
    expect(await host.kept("trustme-agents")).toBeNull();
    expect([...storage.values.keys()].filter((key) => key.startsWith("opencode-kept:"))).toEqual([]);
  } finally {
    core.dispose();
  }
});
