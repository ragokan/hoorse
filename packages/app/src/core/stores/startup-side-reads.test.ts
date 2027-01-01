// The startup side reads publish independently: a slow or failed projects.hidden.list or info.get
// never gates the projects list, and each error surfaces as soon as its own read settles.
import { describe, expect, test } from "nsh/test";
import { buildFixture, FakeLink, FakeTransport, FIXTURE_CONTROL } from "../fixtures";
import { deferred, sleep, until } from "../fixtures/test-helpers";
import type { HostEntry } from "../hosts/registry";
import { HostStore } from "./host-store";

function fixtureHost() {
  const fake = new FakeTransport(buildFixture(1_700_000_000_000), { streamDelayMs: 1 });
  const entry: HostEntry = { id: "local", kind: "local", label: "studio", url: "ws://127.0.0.1:3737/ws" };
  const link = new FakeLink(fake, { status: "offline", localServerId: fake.serverId });
  const host = new HostStore("local", () => entry, link);
  return { fake, link, host };
}

describe("independent startup side reads", () => {
  test("projects and hidden projects publish while info.get is held", async () => {
    const { fake, link, host } = fixtureHost();
    const hiddenGate = deferred<void>();
    const infoGate = deferred<void>();
    let hiddenStarted = false;
    fake.addRpcHandler(async (method) => {
      if (method === "projects.hidden.list") {
        hiddenStarted = true;
        await hiddenGate.promise;
        return undefined;
      }
      if (method === "info.get") await infoGate.promise;
      return undefined;
    });
    try {
      link.setStatus("online");
      await until(() => host.projects().length > 0, "projects while hidden and info are held", 400);
      expect(host.projects().map((project) => project.id)).toContain("prj_aurora");
      expect(host.controlFolder()).toBe(null);
      expect(host.foldersLoading()).toBe(true);
      expect(hiddenStarted).toBe(true);

      fake.hiddenProjectIDs = ["prj_hidden_fixture"];
      hiddenGate.resolve();
      await until(() => host.hiddenProjectIDs().includes("prj_hidden_fixture"), "hidden while info is held", 400);
      expect(host.controlFolder()).toBe(null);
      expect(host.foldersLoading()).toBe(true);

      infoGate.resolve();
      await until(() => host.controlFolder() === FIXTURE_CONTROL, "the control folder");
      await until(() => !host.foldersLoading(), "folders answered");
    } finally {
      hiddenGate.resolve();
      infoGate.resolve();
      host.dispose();
    }
  });

  test("a slow projects read cannot put back what a newer one replaced", async () => {
    const { fake, link, host } = fixtureHost();
    const gate = deferred<void>();
    let reads = 0;
    fake.addRoute(async (call, next) => {
      if (call.path !== "/api/worktree" || call.query?.projectID !== "prj_aurora" || reads++) return undefined;
      const before = await next();
      await gate.promise;
      return before;
    });
    const worktrees = () => host.projects().find((project) => project.id === "prj_aurora")?.worktrees ?? [];
    try {
      link.setStatus("online");
      await until(() => reads === 1, "the first read");
      fake.createWorktree("prj_aurora", "made-meanwhile");
      await until(() => worktrees().some((directory) => directory.endsWith("made-meanwhile")), "the newer read");
      gate.resolve();
      await sleep(50);
      expect(worktrees().some((directory) => directory.endsWith("made-meanwhile"))).toBe(true);
    } finally {
      gate.resolve();
      host.dispose();
    }
  });
  test("a late projects.list answer replaces the native fallback and brings its icons and throwaway marks", async () => {
    const { fake, link, host } = fixtureHost();
    const gate = deferred<void>();
    const icon = "data:image/png;base64,aW1hZ2U=";
    const pluginRows = fake.data.projects.map((project) =>
      project.id === "prj_lab" ? { ...project, icon: { url: icon }, temporary: true } : project,
    );
    fake.addRpcHandler(async (method) => {
      if (method === "projects.list") {
        await gate.promise;
        return { output: pluginRows };
      }
      return undefined;
    });
    try {
      link.setStatus("online");
      // The 1.5 s deadline expires first and the native /api/project fallback publishes without icon.url.
      await until(() => host.projects().length > 0, "the native fallback projects", 2500);
      expect(host.projects().find((project) => project.id === "prj_lab")?.icon?.url).toBeUndefined();
      gate.resolve();
      // The plugin answer lands late: its rows replace the fallback.
      await until(() => host.projects().find((project) => project.id === "prj_lab")?.icon?.url === icon, "the late plugin icon");
      expect(host.projects().find((project) => project.id === "prj_lab")?.temporary).toBe(true);
    } finally {
      gate.resolve();
      host.dispose();
    }
  });

  test("a failed hidden list surfaces while info.get is still held", async () => {
    const { fake, link, host } = fixtureHost();
    const infoGate = deferred<void>();
    fake.addRpcHandler(async (method) => {
      if (method === "info.get") await infoGate.promise;
      return undefined;
    });
    fake.failures.set("POST /api/rpc/opencode-improved/projects.hidden.list", new Error("hidden read failed"));
    try {
      link.setStatus("online");
      await until(() => host.projects().length > 0, "projects while info is held", 400);
      await until(() => String(host.projectsError() ?? "").includes("hidden read failed"), "the hidden error while info is held", 400);
      expect(host.controlFolder()).toBe(null);
      expect(host.foldersLoading()).toBe(true);
      infoGate.resolve();
      await until(() => host.controlFolder() === FIXTURE_CONTROL, "the control folder");
      await until(() => !host.foldersLoading(), "folders answered");
      expect(String(host.projectsError() ?? "")).toContain("hidden read failed");
    } finally {
      infoGate.resolve();
      host.dispose();
    }
  });
});
