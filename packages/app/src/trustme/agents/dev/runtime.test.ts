// The #trustme hooks (src/trustme/index.ts) exercised directly: Trustme's runtime registers its screen/slots and
// answers sessionTitle once loaded. Test runs resolve #trustme to off.ts, so this imports index.ts directly.
import { expect, test } from "nsh/test";
// The slot module itself, not the app barrel: the barrel re-exports desktop file helpers whose NSH types vary by host.
import { SidebarSlot } from "../../../app/layout/slots";
import { withExtFixtures } from "../../../core/ext/fixtures";
import { FOLDERS, createFixtureCore, fixtureIds, fixtureTransport } from "../../../core/fixtures";
import { trustme } from "../../index";
import { trustmeAgents } from "../store";

const pause = (ms = 10) => new Promise<void>((resolve) => setTimeout(resolve, ms));
async function until<T>(read: () => T | null | undefined | false, what: string): Promise<T> {
  for (let i = 0; i < 300; i++) {
    const value = read();
    if (value) return value;
    await pause();
  }
  throw new Error("Timed out waiting for " + what);
}

test("the Trustme build hooks answer sessionTitle for an agent's main conversation and register its sidebar", async () => {
  const core = createFixtureCore();
  const transport = fixtureTransport(core);
  withExtFixtures(core);
  transport.addRpcHandler((method) => {
    if (method !== "trustme.agents.list") return undefined;
    return {
      output: {
        payload: {
          agents: [
            { directory: FOLDERS.aurora, name: "Aurora Helper", owner: "alex", sharedWith: [], activity: { running: false, needsYou: 0, unread: 0 }, mainSessionId: fixtureIds.idle },
          ],
        },
      },
    };
  });
  const disposeFeatures = trustme!.registerFeatures!(core);
  const disposeSidebar = trustme!.registerSidebar!();
  const store = trustmeAgents(core.host("local")!);
  const release = store.retain();
  try {
    await until(() => store.data()?.length === 1, "the agent list read");
    expect(trustme!.sessionTitle!("local", FOLDERS.aurora, fixtureIds.idle)).toBe("Aurora Helper");
    expect(trustme!.sessionTitle!("local", FOLDERS.aurora, fixtureIds.working)).toBeNull();
    expect(trustme!.sessionTitle!("local", "/some/other/folder", fixtureIds.idle)).toBeNull();
    expect(trustme!.sessionTitle!("missing-host", FOLDERS.aurora, fixtureIds.idle)).toBeNull();
    await until(() => SidebarSlot.current() !== null, "the Trustme sidebar registration");
  } finally {
    release();
    disposeSidebar();
    disposeFeatures();
  }
});
