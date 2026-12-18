import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdir, realpath, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import {
  openCodeEnvironment,
  signalGroup,
  startOpenCode,
  type OpenCodeService,
} from "../../test-utils/opencode";
import { spawnTestProcess } from "../../test-utils/opencode-process";
import { eventually, git, improvedPlugin, repository, requests } from "../../test-utils/fixtures";

test("project presentation shows static icons without changing native icon ownership", async () => {
  const service = await startOpenCode({ plugins: [improvedPlugin], config: { snapshots: false } });
  const api = requests(service);
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="blue"/></svg>';
  const expected = `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
  try {
    const directory = await repository(service.root, "static-icons");
    await mkdir(join(directory, "static"));
    await Bun.write(join(directory, "static/favicon.svg"), svg);
    const session = await service.client.session.create({ location: { directory } });
    const control = join(service.root, "data/opencode-improved/control");
    await mkdir(control, { recursive: true });
    const unsupported = await api.request(
      "/api/rpc/opencode-improved/projects.legacy_missing",
      control,
      { input: null },
    );
    expect(unsupported.status).toBe(400);
    expect(await unsupported.json()).toMatchObject({
      _tag: "RpcError",
      type: "rpc.method_not_found",
      message: "Unknown RPC method: opencode-improved.projects.legacy_missing",
    });
    // Removed with Codex quota reporting, and `projects.update`, now OpenCode's own PATCH /api/project/{id}:
    // an older Hoorse meets the same typed refusal.
    for (const method of ["accounts.preferences.get", "usage.codex.get", "projects.update"]) {
      const removed = await api.request(`/api/rpc/opencode-improved/${method}`, control, {
        input: {},
      });
      expect(removed.status).toBe(400);
      expect(await removed.json()).toMatchObject({
        _tag: "RpcError",
        type: "rpc.method_not_found",
        message: `Unknown RPC method: opencode-improved.${method}`,
      });
    }
    const raw = () =>
      service.client.project
        .list()
        .then((rows) => rows.find((row) => row.id === session.projectID));
    // OpenCode 2.6.0 discovers `static/favicon.svg` itself; the projection leaves native's icon as it is.
    await eventually(async () => expect((await raw())?.icon?.url).toBe(expected));
    const projected = async () =>
      (await api.rpc(control, "projects.list", null)).find(
        (row: { id: string }) => row.id === session.projectID,
      );
    expect((await projected()).icon.url).toBe(expected);
    expect((await raw())?.icon?.url).toBe(expected);
    expect((await raw())?.icon?.override).toBeUndefined();
    const manual =
      "data:image/svg+xml;base64," + Buffer.from(svg.replace("blue", "red")).toString("base64");
    await api.json(
      `/api/project/${session.projectID}`,
      undefined,
      { icon: { override: manual, color: "red" } },
      "PATCH",
    );
    expect((await projected()).icon.override).toBe(manual);
    // Native's own icon stays beside the override; the plugin discovers nothing more.
    expect((await projected()).icon.url).toBe(expected);
    await api.json(
      `/api/project/${session.projectID}`,
      undefined,
      { icon: { override: "" } },
      "PATCH",
    );
    expect((await projected()).icon).toMatchObject({ url: expected, color: "red" });
    expect((await raw())?.icon?.url).toBe(expected);
    expect((await raw())?.icon?.override).toBeUndefined();
    const nativeDirectory = await repository(service.root, "native-icons");
    // Native identity uses the root commit; these independent fixtures must not share it.
    await Bun.write(join(nativeDirectory, "file.txt"), "native icon fixture\n");
    await git(nativeDirectory, "add", "file.txt");
    await git(nativeDirectory, "commit", "--amend", "--no-edit");
    await mkdir(join(nativeDirectory, "public"));
    await mkdir(join(nativeDirectory, "static"));
    await Bun.write(join(nativeDirectory, "public/favicon.svg"), svg.replace("blue", "green"));
    await Bun.write(join(nativeDirectory, "static/favicon.svg"), svg);
    const nativeSession = await service.client.session.create({
      location: { directory: nativeDirectory },
    });
    expect(nativeSession.projectID).not.toBe(session.projectID);
    let nativeURL: string | undefined;
    await eventually(async () => {
      nativeURL = (await service.client.project.list()).find(
        (row) => row.id === nativeSession.projectID,
      )?.icon?.url;
      expect(nativeURL).toBeString();
    });
    const rows = await api.rpc(control, "projects.list", null);
    expect(rows.find((row: { id: string }) => row.id === nativeSession.projectID)?.icon?.url).toBe(
      nativeURL,
    );
    expect(nativeURL).not.toBe(expected);

    // Icons are OpenCode's alone. Its walk stops four folders down, so a favicon five down (where
    // Hoorse's own lives) gets none; a link to it four down is found and passed through unchanged.
    const png = Buffer.alloc(33);
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(png);
    png.writeUInt32BE(13, 8);
    png.write("IHDR", 12, "ascii");
    png.writeUInt32BE(16, 16);
    png.writeUInt32BE(16, 20);
    const iconRepository = async (name: string, linked: boolean) => {
      const folder = await repository(service.root, name);
      await Bun.write(join(folder, "file.txt"), `${name}\n`);
      await git(folder, "add", "file.txt");
      await git(folder, "commit", "--amend", "--no-edit");
      await mkdir(join(folder, "packages/app/assets/images"), { recursive: true });
      await Bun.write(join(folder, "packages/app/assets/images/favicon.png"), png);
      if (linked)
        await symlink("images/favicon.png", join(folder, "packages/app/assets/favicon.png"));
      return (await service.client.session.create({ location: { directory: folder } })).projectID;
    };
    const deepID = await iconRepository("deep-icon", false);
    const linkedID = await iconRepository("linked-icon", true);
    const pngURL = `data:image/png;base64,${png.toString("base64")}`;
    await eventually(async () =>
      expect(
        (await service.client.project.list()).find((row) => row.id === linkedID)?.icon?.url,
      ).toBe(pngURL),
    );
    const listed = await api.rpc(control, "projects.list", null);
    expect(listed.find((row: { id: string }) => row.id === linkedID)?.icon?.url).toBe(pngURL);
    expect(listed.find((row: { id: string }) => row.id === deepID)?.icon?.url).toBeUndefined();
  } finally {
    await service.stop();
  }
}, 30_000);

test("projects update preserves commands and hide round-trips with a revision", async () => {
  const service = await startOpenCode({
    plugins: [improvedPlugin],
    config: { snapshots: false },
  });
  const api = requests(service);
  try {
    const directory = await repository(service.root);
    const location = await api.json("/api/location", directory);
    const projectID = location.project.id;
    const commands = { start: "printf preserved > setup.txt" };
    await api.json(`/api/project/${projectID}`, undefined, { commands }, "PATCH");
    const control = join(service.root, "data/opencode-improved/control");
    await mkdir(control, { recursive: true });
    const updated = await api.json(
      `/api/project/${projectID}`,
      undefined,
      { name: "Renamed", icon: { color: "purple", override: "GitBranch" } },
      "PATCH",
    );
    expect(updated.name).toBe("Renamed");
    expect(updated.icon.color).toBe("purple");
    expect(updated.commands).toEqual(commands);
    // OpenCode names the real path; the temp root is /var, a link to /private/var, on macOS.
    expect(updated.canonical).toBe(await realpath(directory));
    const tree = await service.client.worktree.create({ projectID, name: "native-project-setup" });
    expect(
      (await service.client.worktree.list({ projectID })).find(
        (row) => row.directory === tree.directory,
      ),
    ).toMatchObject({ strategy: "git" });
    expect(await Bun.file(join(tree.directory, "setup.txt")).text()).toBe("preserved");
    const before = await api.rpc(control, "projects.hidden.list", null);
    const hidden = await api.rpc(control, "projects.hide", { projectID, hidden: true });
    expect(hidden.projectIDs).toContain(projectID);
    expect(hidden.rev).toBe(before.rev + 1);
    expect(await api.rpc(control, "projects.hidden.list", null)).toEqual(hidden);
    const visible = await api.rpc(control, "projects.hide", { projectID, hidden: false });
    expect(visible.projectIDs).not.toContain(projectID);
    expect(visible.rev).toBe(hidden.rev + 1);
    const projects = await api.json("/api/project");
    expect(projects.find((project: { id: string }) => project.id === projectID).commands).toEqual(
      commands,
    );
    const wrongFolder = await api.request("/api/rpc/opencode-improved/projects.hide", directory, {
      input: { projectID, hidden: true },
    });
    expect(await wrongFolder.json()).toEqual(
      expect.objectContaining({
        data: expect.objectContaining({ code: "control_folder_required" }),
      }),
    );
  } finally {
    await service.stop();
  }
}, 35000);

test("projects.list marks throwaway folders and leaves them, their sessions and the hidden set alone", async () => {
  const service = await startOpenCode({
    plugins: [improvedPlugin],
    config: { snapshots: false },
  });
  const api = requests(service);
  try {
    // The service's TMPDIR is <root>/tmp and its HOME is <root>: one project in each.
    const throwaway = await repository(join(service.root, "tmp"), "scratch-work");
    const kept = await repository(service.root, "kept");
    // Native identity uses the root commit; these independent fixtures must not share it.
    await Bun.write(join(kept, "file.txt"), "kept fixture\n");
    await git(kept, "add", "file.txt");
    await git(kept, "commit", "--amend", "--no-edit");
    const session = await service.client.session.create({ location: { directory: throwaway } });
    const other = await service.client.session.create({ location: { directory: kept } });
    expect(other.projectID).not.toBe(session.projectID);
    const control = join(service.root, "data/opencode-improved/control");
    await mkdir(control, { recursive: true });
    const listed = async (projectID: string) =>
      (await api.rpc(control, "projects.list", null)).find(
        (row: { id: string }) => row.id === projectID,
      );
    expect(await listed(session.projectID)).toMatchObject({
      canonical: await realpath(throwaway),
      temporary: true,
    });
    expect(await listed(other.projectID)).not.toHaveProperty("temporary");
    // The mark hides the project from Hoorse's lists only: native rows and sessions are as they were.
    expect(
      (await service.client.project.list()).find((row) => row.id === session.projectID),
    ).not.toHaveProperty("temporary");
    expect((await service.client.session.list()).data.some((row) => row.id === session.id)).toBe(
      true,
    );
    // The temp rule is not the manual hidden set: that stays empty, and a hide and a show leave the mark alone.
    expect((await api.rpc(control, "projects.hidden.list", null)).projectIDs).toEqual([]);
    await api.rpc(control, "projects.hide", { projectID: other.projectID, hidden: true });
    expect((await api.rpc(control, "projects.hidden.list", null)).projectIDs).toEqual([
      other.projectID,
    ]);
    expect(await listed(other.projectID)).not.toHaveProperty("temporary");
    await api.rpc(control, "projects.hide", { projectID: other.projectID, hidden: false });
    expect((await api.rpc(control, "projects.hidden.list", null)).projectIDs).toEqual([]);
    expect(await listed(session.projectID)).toMatchObject({ temporary: true });
  } finally {
    await service.stop();
  }
}, 35000);

// OpenCode archives a project whose folders are all gone once it has been idle for an hour, and then
// stops listing it. Its sweep runs when OpenCode starts and hourly after, so this ages the projects in
// the stopped service's database and serves the same root again (the daemon's `isolatedOpenCode()`
// restart does the same).
async function restartAfterAging(service: OpenCodeService, projectIDs: readonly string[]) {
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  signalGroup(service.pid, "SIGTERM");
  for (let waited = 0; alive(service.pid); waited += 20) {
    if (waited > 10_000) throw new Error("OpenCode did not stop");
    await Bun.sleep(20);
  }
  {
    using database = new Database(service.database);
    const aged = Date.now() - 2 * 60 * 60 * 1000;
    for (const id of projectIDs)
      database.run("UPDATE project SET time_updated = ?, time_active = ? WHERE id = ?", [
        aged,
        aged,
        id,
      ]);
  }
  const owner = await spawnTestProcess(
    {
      binary: service.binary,
      args: ["serve", "--hostname", "127.0.0.1", "--port", "0"],
      stdio: false,
    },
    {
      cwd: service.directory,
      env: { ...openCodeEnvironment(service.root), OPENCODE_PASSWORD: service.password },
    },
  );
  try {
    const url = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("OpenCode restart timed out")), 20_000);
      let output = "";
      owner.stdout.on("data", (chunk: Buffer) => {
        output += chunk.toString();
        const match = /https?:\/\/127\.0\.0\.1:(\d+)/.exec(output);
        if (!match) return;
        clearTimeout(timer);
        resolve(match[0]);
      });
      owner.stderr.resume();
      owner.owner.once("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`OpenCode restart exited ${code}`));
      });
    });
    return { url, pid: owner.pid, stop: () => owner.stop() };
  } catch (error) {
    await owner.stop();
    throw error;
  }
}

test("projects.list keeps a project whose folder is gone until OpenCode's sweep archives it, and the hidden set is the sweep's to leave alone", async () => {
  const service = await startOpenCode({ plugins: [improvedPlugin], config: { snapshots: false } });
  const api = requests(service);
  let restarted: Awaited<ReturnType<typeof restartAfterAging>> | undefined;
  try {
    const projectIn = async (name: string) => {
      const directory = await repository(service.root, name);
      // Native identity uses the root commit; these independent fixtures must not share it.
      await Bun.write(join(directory, "file.txt"), `${name} fixture\n`);
      await git(directory, "add", "file.txt");
      await git(directory, "commit", "--amend", "--no-edit");
      const session = await service.client.session.create({ location: { directory } });
      return { directory, id: session.projectID };
    };
    const kept = await projectIn("kept");
    const hiddenKept = await projectIn("hidden-kept");
    const gone = await projectIn("gone");
    const hiddenGone = await projectIn("hidden-gone");
    expect(new Set([kept.id, hiddenKept.id, gone.id, hiddenGone.id]).size).toBe(4);
    const control = join(service.root, "data/opencode-improved/control");
    await mkdir(control, { recursive: true });
    for (const project of [hiddenKept, hiddenGone])
      await api.rpc(control, "projects.hide", { projectID: project.id, hidden: true });
    const hiddenIDs = [hiddenKept.id, hiddenGone.id].sort();
    await rm(gone.directory, { recursive: true, force: true });
    await rm(hiddenGone.directory, { recursive: true, force: true });
    const listed = async (requestsTo: typeof api) =>
      (await requestsTo.rpc(control, "projects.list", null)).map((row: { id: string }) => row.id);
    // OpenCode still lists a project whose folder is gone, and so does the plugin: it prunes nothing.
    expect((await service.client.project.list()).map((row) => row.id)).toContain(gone.id);
    expect(await listed(api)).toEqual(
      expect.arrayContaining([kept.id, hiddenKept.id, gone.id, hiddenGone.id]),
    );
    restarted = await restartAfterAging(service, [kept.id, hiddenKept.id, gone.id, hiddenGone.id]);
    const swept = requests({ ...service, url: restarted.url, pid: restarted.pid });
    // The sweep archives the two projects whose folders are gone, hidden or not.
    await eventually(async () => {
      const ids = await listed(swept);
      expect(ids).not.toContain(gone.id);
      expect(ids).not.toContain(hiddenGone.id);
    });
    expect(await listed(swept)).toEqual(expect.arrayContaining([kept.id, hiddenKept.id]));
    expect((await swept.json("/api/project")).map((row: { id: string }) => row.id)).not.toContain(
      gone.id,
    );
    // Hiding is the user's: the sweep neither adds to the set nor drops from it.
    expect((await swept.rpc(control, "projects.hidden.list", null)).projectIDs).toEqual(hiddenIDs);
  } finally {
    await restarted?.stop();
    await service.stop();
  }
}, 60_000);
