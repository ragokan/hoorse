// A needs_user item in a session's metadata is Attention in the Work card and nothing more: the sidebar row,
// its status group, the rollup and the Dock count stay as they were, for a root and for a subagent. A pending
// question or permission still reads needs_input. Fixture sessions only.
import { describe, expect, test } from "nsh/test";
import { WORK_KEY, type WorkNeed } from "@hoorse/protocol/work";
import { fixtureIds, fixtureTransport } from "../fixtures";
import { readyFixtureCore, until } from "../fixtures/test-helpers";
import { createSidebarModel, rollupBuckets, sessionTree } from "./sidebar";
import { sidebarRowSource, type SessionNode } from "../model/tree";
import type { Core } from "../core";
import type { HostStore } from "./host-store";
import { dockBadgeCount } from "../model/status";

const NOW = Date.now();

async function ready(): Promise<{ core: Core; host: HostStore }> {
  const { core, host } = await readyFixtureCore({ now: NOW, streamDelayMs: 1, offlineHost: false }, "the fixture host to sync");
  return { core, host };
}

function need(id: string, title = "Pick the admin route slug"): WorkNeed {
  return { id, title, detail: "Only the owner can choose", messageID: "msg_need", callID: "call_need", created: NOW };
}

function metadata(sessionID: string, needs: WorkNeed[]) {
  return { [WORK_KEY]: { v: 1, sessionID, rev: 1, links: [], needs } };
}

function findNode(nodes: readonly SessionNode[], id: string): SessionNode | undefined {
  for (const node of nodes) {
    if (node.session.id === id) return node;
    const found = findNode(node.children, id);
    if (found) return found;
  }
  return undefined;
}

function row(model: ReturnType<typeof createSidebarModel>, id: string): SessionNode | undefined {
  return model.projects().flatMap((project) => project.nodes).find((node) => node.session.id === id);
}

describe("needs_user items and the sidebar", () => {
  test("an open need leaves the row, its status group and the Dock count alone; a pending permission or question does not", async () => {
    const { core, host } = await ready();
    const fake = fixtureTransport(core);
    const target = fixtureIds.notes;
    await until(() => core.sidebar.ready(), "the sidebar prefs");
    const model = createSidebarModel(core);
    await until(() => row(model, target) !== undefined, "the notes row");
    const dock = () => dockBadgeCount(host.settledActivities()) ?? 0;
    const inNeedsGroup = () =>
      (model.statusGroups().find((group) => group.key === "needs_input")?.nodes ?? []).some((node) => node.session.id === target);
    const before = { dock: dock(), status: host.sessionStatusModel(target), bucket: model.bucket(row(model, target)!) };
    expect(before.status.bucket).toBe("idle");
    expect(inNeedsGroup()).toBe(false);

    fake.emit("session.metadata.updated", { sessionID: target, metadata: metadata(target, [need("need_1")]) });
    await until(() => (host.session(target)?.metadata as { [WORK_KEY]?: unknown } | undefined)?.[WORK_KEY] !== undefined, "the record");
    expect(host.sessionBucket(target)).toBe("idle");
    expect(host.sessionNeedsInput(target)).toBe(false);
    expect(host.sessionStatusModel(target)).toEqual(before.status);
    expect(model.bucket(row(model, target)!)).toBe(before.bucket);
    expect(inNeedsGroup()).toBe(false);
    expect(dock()).toBe(before.dock);
    // A host sync re-reads the record and still marks nothing.
    await host.sync();
    expect(host.sessionBucket(target)).toBe("idle");
    expect(dock()).toBe(before.dock);

    // A pending permission on the same session does all of it.
    fake.emit("permission.asked", { id: "per_notes", sessionID: target, action: "edit", resources: [] });
    await until(() => host.sessionBucket(target) === "needs_input", "the permission");
    expect(host.sessionNeedsInput(target)).toBe(true);
    expect(host.sessionStatusModel(target).label).toBe("Needs You");
    await until(() => model.bucket(row(model, target)!) === "needs_input", "the row's rolled-up bucket");
    await until(() => inNeedsGroup(), "the notes row in the needs_input group");
    expect(dock()).toBe(before.dock + 1);
    fake.emit("permission.replied", { sessionID: target, requestID: "per_notes", reply: "once" });
    await until(() => host.sessionBucket(target) === "idle", "the answered permission");
    expect(dock()).toBe(before.dock);

    // The fixture's real pending question reads the same.
    expect(host.sessionBucket(fixtureIds.needsAnswer)).toBe("needs_input");
    expect(host.sessionNeedsInput(fixtureIds.needsAnswer)).toBe(true);
    core.dispose();
  });

  test("a subagent's stored need marks neither its row nor its parent's; its permission still rolls up to the parent", async () => {
    const { core, host } = await ready();
    const fake = fixtureTransport(core);
    const parent = fixtureIds.parent;
    const child = fixtureIds.childDone;
    await until(() => core.sidebar.ready(), "the sidebar prefs");
    const model = createSidebarModel(core);
    await until(() => row(model, parent) !== undefined, "the parent row");
    const before = model.bucket(row(model, parent)!);
    const childBucket = host.sessionBucket(child);
    const dock = () => dockBadgeCount(host.settledActivities()) ?? 0;
    const dockBefore = dock();
    const treeBucket = (id: string) => {
      const node = findNode(sessionTree(core.hosts()), id)!;
      return rollupBuckets(core.hosts(), [sidebarRowSource(node)]).get(sidebarRowSource(node));
    };

    fake.emit("session.metadata.updated", { sessionID: child, metadata: metadata(child, [need("need_child")]) });
    await until(() => (host.session(child)?.metadata as { [WORK_KEY]?: unknown } | undefined)?.[WORK_KEY] !== undefined, "the child's record");
    expect(host.sessionBucket(child)).toBe(childBucket);
    expect(host.sessionNeedsInput(child)).toBe(false);
    expect(treeBucket(child)).not.toBe("needs_input");
    expect(model.bucket(row(model, parent)!)).toBe(before);
    expect(treeBucket(parent)).toBe(before);
    expect(dock()).toBe(dockBefore);

    fake.emit("permission.asked", { id: "per_child", sessionID: child, action: "edit", resources: [] });
    await until(() => host.sessionBucket(child) === "needs_input", "the child's permission");
    await until(() => model.bucket(row(model, parent)!) === "needs_input", "the parent's row");
    expect(treeBucket(parent)).toBe("needs_input");
    fake.emit("permission.replied", { sessionID: child, requestID: "per_child", reply: "once" });
    await until(() => model.bucket(row(model, parent)!) === before, "the parent cleared");
    core.dispose();
  });
});
