// Session tree, sidebar rows and project grouping.
import { describe, expect, test } from "nsh/test";
import type { SessionInfo } from "../types";
import {
  archivedSessions,
  createSessionTreeProjection,
  filterMissingFolderNodes,
  folderIdentityKey,
  projectSessionTree,
  projectSidebarRows,
  resolvedFolderNodes,
  sidebarRowSource,
  type SessionNode,
} from "./tree";
import {
  compareProjects,
  compareSessions,
  groupProjectSessions,
  projectOptions,
  sessionTitle,
} from "./projects";
import { testSession as session } from "../fixtures/test-helpers";

const ids = (nodes: readonly SessionNode[]) => nodes.map((node) => node.session.id);
const sorted = <T>(list: T[]) => [...list].sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));

function legacyRoot(id: string, parent: string, changes: Partial<SessionInfo> = {}) {
  return session(id, {
    metadata: {
      "opencode-improved": { v: 1, sessionID: id, rev: 1, parent: { hostID: "oc-a", sessionID: parent, depth: 1 } },
    },
    ...changes,
  });
}

function annotated(id: string, sideChats: string[], changes: Partial<SessionInfo> = {}) {
  return session(id, { metadata: { "opencode-improved": { v: 1, sessionID: id, rev: 1, sideChats } }, ...changes });
}

describe("session tree", () => {
  test("a nested session names its parent's host; a root names none", () => {
    const parent = session("parent", { time: { created: 1, updated: 1 } });
    const child = session("child", { parentID: parent.id, time: { created: 2, updated: 2 } });
    const [root] = projectSessionTree([{ serverId: "a", catalog: [parent, child] }]);
    expect([root!.parentServerId, root!.children[0]!.parentServerId]).toEqual([undefined, "a"]);
  });

  for (const archived of [false, true])
    test(`promotes surviving orphans and their descendants (archived: ${archived})`, () => {
      const orphan = session("orphan", { parentID: "removed", time: { created: 1, updated: 1, archived: archived ? 2 : undefined } });
      const child = session("child", { parentID: orphan.id, time: orphan.time });
      const tree = projectSessionTree([{ serverId: "a", catalog: [orphan, child] }], { archived });
      expect(tree).toHaveLength(1);
      expect(tree[0]!.session).toEqual(orphan);
      expect(ids(tree[0]!.children)).toEqual([child.id]);
    });

  test("omits an open Side chat and its subagent, which live in the side panel", () => {
    const catalog = [annotated("parent", ["chat"]), session("chat"), session("chat-child", { parentID: "chat" }), session("other")];
    const tree = projectSessionTree([{ serverId: "a", catalog }]);
    expect(ids(tree).sort()).toEqual(["other", "parent"]);
    expect(tree.flatMap((node) => node.children)).toEqual([]);
  });

  test("keeps a Side chat and its subagent when the side panel asks for them", () => {
    const catalog = [annotated("parent", ["chat"]), session("chat"), session("chat-child", { parentID: "chat" })];
    const tree = projectSessionTree([{ serverId: "a", catalog }], { keepSideChats: true });
    expect(ids(tree.find((node) => node.session.id === "chat")!.children)).toEqual(["chat-child"]);
  });

  test("lists a fork again once its parent no longer lists it as a Side chat", () => {
    const fork = session("fork");
    const open = projectSessionTree([{ serverId: "a", catalog: [annotated("parent", ["fork"]), fork] }]);
    const closed = projectSessionTree([{ serverId: "a", catalog: [annotated("parent", []), fork] }]);
    expect(ids(open)).toEqual(["parent"]);
    expect(ids(closed).sort()).toEqual(["fork", "parent"]);
  });

  test("reads only a list its own session owns, and only within its host", () => {
    const copied = session("copy", {
      metadata: { "opencode-improved": { v: 1, sessionID: "parent", rev: 1, sideChats: ["victim"] } },
    });
    const tree = projectSessionTree([
      { serverId: "a", catalog: [copied, session("victim")] },
      { serverId: "b", catalog: [annotated("parent", ["same-id"])] },
      { serverId: "c", catalog: [session("same-id")] },
    ]);
    expect(sorted(tree.map((node) => [node.serverId, node.session.id]))).toEqual([
      ["a", "copy"],
      ["a", "victim"],
      ["b", "parent"],
      ["c", "same-id"],
    ]);
  });

  test("keeps an open Side chat out of the archived list too", () => {
    const time = { created: 1, updated: 2, archived: 2 };
    const tree = archivedSessions([{ serverId: "a", catalog: [annotated("parent", ["chat"], { time }), session("chat", { time })] }]);
    expect(ids(tree)).toEqual(["parent"]);
  });

  test("lists archived branches", () => {
    const time = { created: 1, updated: 2, archived: 2 };
    const tree = archivedSessions([{ serverId: "a", catalog: [session("root", { time }), session("child", { parentID: "root", time })] }]);
    expect(ids(tree)).toEqual(["root"]);
    expect(ids(tree[0]!.children)).toEqual(["child"]);
  });

  test("an archived session of an open parent is a root of the archived list, after the others; one inside a Side chat is not listed", () => {
    const at = (updated: number, archived?: number) => ({ created: 1, updated, archived });
    const tree = archivedSessions([
      { serverId: "a", catalog: [
        annotated("open", ["chat"], { time: at(1) }),
        session("held", { parentID: "open", time: at(9, 2) }),
        session("held-child", { parentID: "held", time: at(8, 2) }),
        session("chat", { time: at(1) }),
        session("chat-child", { parentID: "chat", time: at(9, 2) }),
        session("root", { time: at(3, 2) }),
      ] },
      { serverId: "b", catalog: [session("newest", { time: at(5, 2) })] },
    ]);
    expect(ids(tree)).toEqual(["newest", "root", "held"]);
    expect(ids(tree[2]!.children)).toEqual(["held-child"]);
  });

  test("nests CLI-created native children and omits archived roots", () => {
    const catalog = [
      session("child", { parentID: "parent" }),
      session("parent"),
      session("archived", { time: { created: 1, updated: 1, archived: 2 } }),
    ];
    const tree = projectSessionTree([{ serverId: "a", catalog }]);
    expect(ids(tree)).toEqual(["parent"]);
    expect(ids(tree[0]!.children)).toEqual(["child"]);
  });

  test("never nests a root under a parent on another host, whatever an older plugin recorded", () => {
    const tree = projectSessionTree([
      { serverId: "daemon-a", catalog: [session("parent")] },
      { serverId: "daemon-b", catalog: [legacyRoot("child", "parent"), session("native", { parentID: "child" })] },
    ]);
    expect(sorted(tree.map((node) => [node.serverId, node.session.id]))).toEqual([
      ["daemon-a", "parent"],
      ["daemon-b", "child"],
    ]);
    const child = tree.find((node) => node.session.id === "child")!;
    expect(child.parentServerId).toBeUndefined();
    expect(ids(child.children)).toEqual(["native"]);
  });

  test("memoizes hidden ancestors once per node on a deep chain", () => {
    const count = 40;
    const catalog: SessionInfo[] = [];
    let idReads = 0;
    let previous: string | undefined;
    for (let index = 0; index < count; index++) {
      const id = `node-${index}`;
      const item = session(id, { parentID: previous, time: { created: index, updated: count - index } });
      Object.defineProperty(item, "id", {
        configurable: true,
        get() {
          idReads += 1;
          return id;
        },
      });
      catalog.push(item);
      previous = id;
    }
    const tree = projectSessionTree([{ serverId: "a", catalog }]);
    expect(tree).toHaveLength(1);
    let depth = 0;
    let node = tree[0]!;
    while (node.children.length) {
      node = node.children[0]!;
      depth += 1;
    }
    expect(depth).toBe(count - 1);
    // The old per-node walk read every ancestor's id; the memo reads each node's id a small constant.
    expect(idReads).toBeLessThanOrEqual(count * 4);
  });

  test("keeps orphan children visible, hides descendants of archived parents, and exposes cycles once", () => {
    const catalog = [
      session("archived", { time: { created: 1, updated: 1, archived: 2 } }),
      session("hidden", { parentID: "archived" }),
      session("orphan", { parentID: "missing" }),
      session("cycle-a", { parentID: "cycle-b" }),
      session("cycle-b", { parentID: "cycle-a" }),
    ];
    const tree = projectSessionTree([{ serverId: "a", catalog }]);
    expect(ids(tree)).toEqual(["orphan", "cycle-a"]);
    expect(ids(tree[1]!.children)).toEqual(["cycle-b"]);
    expect(tree[1]!.children[0]!.children).toEqual([]);
  });

  test("orders roots newest-updated first", () => {
    const catalog = [
      session("old", { time: { created: 1, updated: 10 } }),
      session("new", { time: { created: 1, updated: 30 } }),
      session("mid", { time: { created: 1, updated: 20 } }),
    ];
    expect(ids(projectSessionTree([{ serverId: "a", catalog }]))).toEqual(["new", "mid", "old"]);
  });
});

function node(id: string, directory = "/repo", children: SessionNode[] = [], serverId = "local", projectID = "prj_test"): SessionNode {
  return { serverId, session: session(id, { projectID, location: { directory } }), children };
}

describe("sidebar rows", () => {
  test("lists root sessions only, whatever their children's folder or host", () => {
    const child = node("child");
    const parent = node("parent", "/repo", [child, node("folder", "/elsewhere"), node("remote", "/repo", [], "remote")]);
    const rows = projectSidebarRows([parent, node("other-root")]);
    expect(rows.map((entry) => [entry.session.id, entry.children])).toEqual([
      ["parent", []],
      ["other-root", []],
    ]);
    // The semantic tree keeps every child, and the row reads its status from it.
    expect(parent.children).toHaveLength(3);
    expect(sidebarRowSource(rows[0]!)).toBe(parent);
    const catalog = [parent.session, { ...node("nested").session, parentID: "parent" }];
    expect(projectSessionTree([{ serverId: "local", catalog }])[0]!.children).toHaveLength(1);
  });

  test("keeps a row while its tree node is unchanged", () => {
    const project = createSessionTreeProjection("local");
    const parent = { ...node("parent").session, time: { created: 1, updated: 3 } };
    const child = { ...node("child", "/wt").session, parentID: "parent" };
    const other = { ...node("other").session, time: { created: 1, updated: 1 } };
    const rows = (...catalog: SessionInfo[]) => projectSidebarRows(project(catalog));
    const first = rows(parent, child, other);
    const second = rows(parent, child, { ...other, title: "Renamed" });
    expect(second[0]).toBe(first[0]);
    expect(second[1]).not.toBe(first[1]);
  });

  test("keeps the missing-folder pass and the row pass from replacing each other's rows", () => {
    const root = node("root", "/repo", [node("same-folder-child", "/repo")]);
    const identities = new Map([[folderIdentityKey("local", "/repo"), { directory: "/repo", projectID: "git" }]]);
    const pass = () => ({
      shown: filterMissingFolderNodes([root], identities, () => false)[0]!,
      row: projectSidebarRows([root])[0]!,
    });
    const first = pass();
    expect(first.shown.children).toHaveLength(1);
    expect(first.row.children).toHaveLength(0);
    const second = pass();
    expect(second.shown).toBe(first.shown);
    expect(second.row).toBe(first.row);
  });

  test("a row held for its folder's identity leaves its parent the same object only while nothing is held", () => {
    const child = node("child", "/slow");
    const parent = node("parent", "/repo", [child]);
    expect(resolvedFolderNodes([parent], new Set())[0]).toBe(parent);
    const held = resolvedFolderNodes([parent], new Set([folderIdentityKey("local", "/slow")]))[0]!;
    expect(held).not.toBe(parent);
    expect(held.children).toEqual([]);
  });
});

describe("the shared tree projection (tree.ts createSessionTreeProjection)", () => {
  const parent = { ...node("parent").session, time: { created: 1, updated: 3 } };
  const child = { ...node("child").session, parentID: "parent", time: { created: 1, updated: 2 } };
  const other = { ...node("other").session, time: { created: 1, updated: 1 } };

  test("shares every node whose session and subtree are unchanged", () => {
    const project = createSessionTreeProjection("local");
    const first = project([parent, child, other]);
    expect(project([parent, child, other])).toBe(first);

    const renamed = { ...other, title: "Renamed" };
    const second = project([parent, child, renamed]);
    expect(second[0]).toBe(first[0]);
    expect(second[1]).not.toBe(first[1]);
    expect(second[1]!.session).toBe(renamed);

    const childRenamed = { ...child, title: "Renamed child" };
    const third = project([parent, childRenamed, renamed]);
    expect(third[0]).not.toBe(second[0]);
    expect(third[0]!.children[0]!.session).toBe(childRenamed);
    expect(third[1]).toBe(second[1]);

    const fourth = project([{ ...parent, title: "Renamed parent" }, childRenamed, renamed]);
    expect(fourth[0]).not.toBe(third[0]);
    expect(fourth[0]!.children).toBe(third[0]!.children);
  });

  test("projects the same tree a fresh projection does", () => {
    const project = createSessionTreeProjection("local");
    project([parent, child, other]);
    const moved = { ...child, parentID: undefined };
    expect(project([parent, moved, other])).toEqual(projectSessionTree([{ serverId: "local", catalog: [parent, moved, other] }]));
  });
});

describe("project grouping", () => {
  const time = { created: 1, updated: 1, active: 1 };

  test("uses native project names, retains empty projects, and omits hidden project groups", () => {
    const entry = { serverId: "a", session: session("s", { projectID: "p" }), children: [] };
    const projects = [
      { id: "p", canonical: "/repo", name: "Renamed", sandboxes: [], time },
      { id: "empty", canonical: "/empty", sandboxes: [], time },
    ];
    expect(groupProjectSessions({ projects, nodes: [entry], hidden: [] }).map((group) => [group.name, group.nodes.length])).toEqual([
      ["Renamed", 1],
      ["empty", 0],
    ]);
    expect(groupProjectSessions({ projects, nodes: [entry], hidden: ["p"] }).map((group) => group.id)).toEqual(["empty"]);
  });

  test("sorts visible project names alphabetically and numerically without mutating the catalog", () => {
    const projects = [
      { id: "web", canonical: "/Website", name: "Website" },
      { id: "p10", canonical: "/p10", name: "project 10" },
      { id: "p2", canonical: "/p2", name: "Project 2" },
      { id: "docs", canonical: "/Documentation", name: "Documentation" },
      { id: "hoorse", canonical: "/Hoorse", name: "Hoorse" },
    ];
    const before = [...projects];
    expect(projectOptions(projects, "/control", ["web"]).map((project) => project.id)).toEqual(["docs", "hoorse", "p2", "p10"]);
    expect(projects).toEqual(before);
  });

  test("drops the control folder from the options", () => {
    const projects = [
      { id: "a", canonical: "/a", name: "A" },
      { id: "control", canonical: "/control", name: "Control" },
    ];
    expect(projectOptions(projects, "/control").map((project) => project.id)).toEqual(["a"]);
  });

  test("places old native sessions and visibility under the current folder project", () => {
    const project = { id: "current", canonical: "/trustme", previousProjectIDs: ["plain", "old-git"], sandboxes: [], time };
    const nodes = ["plain", "old-git", "current"].map((projectID) => ({
      serverId: "a",
      session: session(projectID, { projectID, location: { directory: "/trustme" } }),
      children: [],
    }));
    expect(groupProjectSessions({ projects: [project], nodes, hidden: [] })).toEqual([
      { id: "current", name: "trustme", directory: "/trustme", nodes },
    ]);
    expect(groupProjectSessions({ projects: [project], nodes, hidden: ["plain"] })).toEqual([]);
    expect(projectOptions([project], "/control", ["old-git"])).toEqual([]);
  });

  test("groups a worktree folder's sessions under the project that recorded the worktree", () => {
    const folder = "/data/opencode/worktree/abc123/fat-frog";
    const project = { id: "source", canonical: "/code/app", sandboxes: [folder], time };
    const make = (projectID: string, directory: string) => ({
      serverId: "a",
      session: session(`ses_${directory}_${projectID}`, { projectID, location: { directory } }),
      children: [],
    });
    const nodes = [
      make("directory-keyed", folder),
      make("directory-keyed-nested", `${folder}/packages/app`),
      make("source", folder),
      make("elsewhere", "/home/me/notes"),
    ];
    const groups = groupProjectSessions({ projects: [project], nodes, hidden: [] });
    expect(groups.map((group) => [group.id, group.nodes.length])).toEqual([
      ["source", 3],
      ["elsewhere", 1],
    ]);
    expect(groupProjectSessions({ projects: [project], nodes, hidden: ["source"] })).toHaveLength(1);
  });

  test("retains daemon-listed empty projects with surviving sandboxes and global", () => {
    const projects = [
      { id: "p", canonical: "/gone", sandboxes: ["/surviving"], time },
      { id: "global", canonical: "/gone", sandboxes: [], time },
    ];
    expect(groupProjectSessions({ projects, nodes: [], hidden: [] }).map((entry) => entry.id)).toEqual(["p", "global"]);
  });

  test("a session without a known project groups by its project id, named after its folder", () => {
    const groups = groupProjectSessions({ projects: [], nodes: [node("x", "/Users/me/code/thing", [], "a", "prj_unknown")], hidden: [] });
    expect(groups.map((group) => [group.id, group.name, group.directory])).toEqual([["prj_unknown", "thing", "/Users/me/code/thing"]]);
  });
});

describe("ordering", () => {
  const at = (id: string, created: number, busy?: number, updated = created) =>
    ({ serverId: "a", session: session(id, { time: { created, updated, ...(busy ? { busy } : {}) } }), children: [] }) as SessionNode;

  test("sessions: newest created first, ties by id", () => {
    const nodes = [at("b", 1), at("a", 1), at("c", 3)];
    expect(ids(nodes.sort(compareSessions))).toEqual(["c", "a", "b"]);
  });

  test("projects: name (numeric, case-insensitive), then key", () => {
    const projects = [
      { key: "k3", name: "beta" },
      { key: "k1", name: "Alpha 10" },
      { key: "k2", name: "alpha 2" },
      { key: "k4", name: "zeta" },
    ];
    expect(projects.sort(compareProjects).map((project) => project.key)).toEqual(["k2", "k1", "k3", "k4"]);
  });

  test("titles fall back to Untitled session", () => {
    expect(sessionTitle({ title: "  " })).toBe("Untitled session");
    expect(sessionTitle(undefined)).toBe("Untitled session");
    expect(sessionTitle({ title: " Fix it " })).toBe("Fix it");
  });
});