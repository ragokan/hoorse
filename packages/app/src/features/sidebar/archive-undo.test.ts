// Archive from the sidebar (the row menu, the palette and the shortcut all run `archiveSession`): the toast says
// Archived with an Undo. Undo brings the session back in its status group, unpinned: OpenCode clears the pin on archive.
import { describe, expect, test } from "nsh/test";
import { fixtureIds, fixtureTransport } from "../../core/fixtures";
import { readyFixtureCore, testNode, until } from "../../core/fixtures/test-helpers";
import { MOTION } from "../../ui/motion";
import { toast } from "../../ui";
import { archiveSession } from "./actions";
import type { SidebarState } from "./state";

describe("Archive's Undo", () => {
  test("archiving a parent whose subagents finished asks nothing, archives the descendants, and Undo restores them all", async () => {
    const { core, host } = await readyFixtureCore({ streamDelayMs: 1, latencyMs: 0, offlineHost: false });
    const fake = fixtureTransport(core);
    const tree = [fixtureIds.parent, fixtureIds.childRunning, fixtureIds.childDone];
    fake.active.delete(fixtureIds.childRunning);
    const state = { host: () => host } as unknown as SidebarState;

    await archiveSession(state, testNode(fixtureIds.parent));
    expect(fake.archived.has(fixtureIds.parent)).toBe(true);
    expect(tree.every((id) => fake.archived.has(id))).toBe(true);
    const shown = toast.current();
    expect(shown?.message).toBe("Archived");
    expect(shown?.action?.label).toBe("Undo");

    shown!.action!.onPress();
    // Undo restores the whole archived branch: the parent and every archived descendant, including the child that was already archived.
    await until(() => [...tree, fixtureIds.archivedChild].every((id) => !fake.archived.has(id)), "the tree back");
    core.dispose();
  });

  test("archive shows Archived with Undo; Undo brings the session back in its status, unpinned", async () => {
    const { core, host } = await readyFixtureCore({ streamDelayMs: 1, latencyMs: 0, offlineHost: false });
    const fake = fixtureTransport(core);
    const id = fixtureIds.idle;
    await host.setPin(id, true);
    await until(() => host.sessionPinnedAt(id) !== null, "the pin");
    const status = host.sessionStatus(id);
    const state = { host: () => host } as unknown as SidebarState;

    await archiveSession(state, testNode(id));
    expect(fake.archived.has(id)).toBe(true);
    expect(fake.pins.some((pin) => pin.sessionID === id)).toBe(false);
    const shown = toast.current();
    expect(shown?.message).toBe("Archived");
    expect(shown?.action?.label).toBe("Undo");

    shown!.action!.onPress();
    // Undo unarchives on the host, then the catalog re-reads the session (a 30 ms debounce, as History's restore does).
    await until(() => !fake.archived.has(id) && host.session(id)?.time.archived === undefined, "the session back in the catalog");
    expect(host.sessionPinnedAt(id)).toBeNull();
    expect(host.sessionStatus(id)).toEqual(status);
    await until(() => toast.current() === null, "the toast gone");
  });

  test("a toast with an action stays 5000 ms; one without keeps the 2200 ms default", () => {
    // The toast store's dismiss timer is the global setTimeout: record the delay it asks for.
    const delays: number[] = [];
    const realSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = ((_run: () => void, ms?: number) => {
      delays.push(Number(ms));
      return 0 as never;
    }) as unknown as typeof setTimeout;
    try {
      toast.show("Archived", { action: { label: "Undo", onPress: () => undefined } });
      expect(delays[0]).toBe(5000);
      delays.length = 0;
      toast.show("Copied");
      expect(delays[0]).toBe(MOTION.toast);
      expect(MOTION.toast).toBe(2200);
    } finally {
      globalThis.setTimeout = realSetTimeout;
      toast.dismiss();
    }
  });
});
