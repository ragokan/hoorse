// A needs_user item in session metadata gives the sidebar row the same attention a pending
// question does: the session and its ancestors in the rollup read needs_input, and the row clears
// when the item resolves. Fixture sessions only.
import { describe, expect, test } from "nsh/test";
import { WORK_KEY, type WorkNeed } from "@hoorse/protocol/work";
import { createFixtureCore, fixtureIds, fixtureTransport, FOLDERS } from "../fixtures";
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

describe("needs_user attention in the sidebar", () => {
  test("an idle session with an open need reads needs_input like a pending question, and clears on resolve", async () => {
    const { core, host } = await ready();
    const fake = fixtureTransport(core);
    const target = fixtureIds.notes;
    expect(host.sessionBucket(target)).toBe("idle");
    await until(() => core.sidebar.ready(), "the sidebar prefs");
    const model = createSidebarModel(core);
    await until(() => row(model, target) !== undefined, "the notes row");
    expect(model.bucket(row(model, target)!)).toBe("idle");

    fake.emit("session.metadata.updated", { sessionID: target, metadata: metadata(target, [need("need_1")]) });
    await until(() => host.sessionBucket(target) === "needs_input", "the needs_user attention");
    expect(host.sessionNeedsInput(target)).toBe(true);
    expect(host.sessionStatusModel(target).bucket).toBe("needs_input");
    expect(host.sessionStatusModel(target).label).toBe("Needs input");
    await until(() => model.bucket(row(model, target)!) === "needs_input", "the row's rolled-up bucket");
    expect(model.model(row(model, target)!).label).toBe("Needs input");
    // Exactly the model a pending question produces on this fixture.
    expect(host.sessionStatusModel(target)).toEqual(host.sessionStatusModel(fixtureIds.needsAnswer));

    // Resolving removes it: the row returns to its own (idle) state.
    fake.emit("session.metadata.updated", { sessionID: target, metadata: metadata(target, []) });
    await until(() => host.sessionBucket(target) === "idle", "the resolved row");
    expect(host.sessionNeedsInput(target)).toBe(false);
    await until(() => model.bucket(row(model, target)!) === "idle", "the cleared row");
    // A resolved status group no longer lists it under Needs input.
    await until(() => {
      const groups = model.statusGroups();
      const needsInput = groups.find((group) => group.key === "needs_input");
      return !(needsInput?.nodes ?? []).some((node) => node.session.id === target);
    }, "the notes row to leave the needs_input group");

    // The fixture's real pending question still shows the same attention.
    expect(host.sessionBucket(fixtureIds.needsAnswer)).toBe("needs_input");
    expect(host.sessionNeedsInput(fixtureIds.needsAnswer)).toBe(true);
    core.dispose();
  });

  test("a subagent's need rolls up to its parent's sidebar row and status group", async () => {
    const { core, host } = await ready();
    const fake = fixtureTransport(core);
    const parent = fixtureIds.parent;
    const child = fixtureIds.childDone;
    await until(() => core.sidebar.ready(), "the sidebar prefs");
    const model = createSidebarModel(core);
    await until(() => row(model, parent) !== undefined, "the parent row");
    // The parent's own bucket ignores its running child; its sidebar row rolls that child up to Waiting.
    expect(host.sessionBucket(parent)).toBe("idle");
    const before = model.bucket(row(model, parent)!);
    expect(before).toBe("waiting");

    // The need lives on the child's own record (its own sessionID).
    fake.emit("session.metadata.updated", { sessionID: child, metadata: metadata(child, [need("need_child")]) });
    await until(() => host.sessionBucket(child) === "needs_input", "the child's attention");
    expect(model.bucket(row(model, parent)!)).toBe("needs_input");
    expect(model.model(row(model, parent)!).label).toBe("Needs input");
    await until(
      () => (model.statusGroups().find((group) => group.key === "needs_input")?.nodes ?? []).some((node) => node.session.id === parent),
      "the parent in the needs_input group",
    );
    // The parent's tree node rolls up from the child through the sidebar rows' status source.
    const treeParent = findNode(sessionTree(core.hosts()), parent)!;
    expect(rollupBuckets(core.hosts(), [sidebarRowSource(treeParent)]).get(sidebarRowSource(treeParent))).toBe("needs_input");

    fake.emit("session.metadata.updated", { sessionID: child, metadata: metadata(child, []) });
    await until(() => model.bucket(row(model, parent)!) === before, "the parent cleared");
    core.dispose();
  });

  test("a subagent's need stays on its own row and in its parent's tree, but not in the Dock count", async () => {
    const { core, host } = await ready();
    const fake = fixtureTransport(core);
    const parent = fixtureIds.parent;
    const child = fixtureIds.childDone;
    await until(() => core.sidebar.ready(), "the sidebar prefs");
    const model = createSidebarModel(core);
    await until(() => row(model, parent) !== undefined, "the parent row");
    const dock = () => dockBadgeCount(host.settledActivities()) ?? 0;
    const before = dock();

    fake.emit("session.metadata.updated", { sessionID: child, metadata: metadata(child, [need("need_child")]) });
    await until(() => host.sessionBucket(child) === "needs_input", "the child's attention");
    expect(host.sessionStatusModel(child).bucket).toBe("needs_input");
    await until(() => model.bucket(row(model, parent)!) === "needs_input", "the parent's tree");
    expect(dock()).toBe(before);

    // A root's own need still counts.
    fake.emit("session.metadata.updated", { sessionID: parent, metadata: metadata(parent, [need("need_parent")]) });
    await until(() => host.sessionBucket(parent) === "needs_input", "the root's attention");
    expect(dock()).toBe(before + 1);
    core.dispose();
  });

  test("a copied record (another owner) and an archived child's need do not mark the row", async () => {
    const { core, host } = await ready();
    const fake = fixtureTransport(core);
    const target = fixtureIds.notes;
    // The record names another session as owner: readWork reads it as empty.
    fake.emit("session.metadata.updated", {
      sessionID: target,
      metadata: metadata("ses_someone_else", [need("need_copied")]),
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(host.sessionBucket(target)).toBe("idle");
    expect(host.sessionNeedsInput(target)).toBe(false);
    // A need on a child with a copied record (naming another owner) is the owner's, not the child's.
    fake.emit("session.metadata.updated", {
      sessionID: fixtureIds.childDone,
      metadata: metadata(fixtureIds.parent, [need("need_copied_child")]),
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(host.sessionNeedsInput(fixtureIds.childDone)).toBe(false);
    expect(host.sessionBucket(fixtureIds.parent)).not.toBe("needs_input");
    // An archived child's need never reaches the parent row.
    fake.emit("session.metadata.updated", {
      sessionID: fixtureIds.archivedChild,
      metadata: metadata(fixtureIds.archivedChild, [need("need_archived")]),
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(host.sessionBucket(fixtureIds.parent)).not.toBe("needs_input");
    core.dispose();
  });

  test("the attention survives a catalog re-read from the host (metadata comes from the session record)", async () => {
    const { core, host } = await ready();
    const fake = fixtureTransport(core);
    const target = fixtureIds.notes;
    fake.emit("session.metadata.updated", { sessionID: target, metadata: metadata(target, [need("need_1")]) });
    await until(() => host.sessionBucket(target) === "needs_input", "the needs_user attention");
    // A host sync reads the fake's sessions (the fake's absorb applied the metadata update too).
    await host.sync();
    await until(() => host.session(target)?.metadata !== undefined, "the synced record");
    expect(host.sessionBucket(target)).toBe("needs_input");
    expect(host.sessionNeedsInput(target)).toBe(true);
    // Another folder spelling for this session still carries the same record.
    expect(host.session(target)?.location.directory).toBe(FOLDERS.notes);
    core.dispose();
  });
});
