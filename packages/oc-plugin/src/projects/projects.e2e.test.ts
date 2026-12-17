import { expect, test } from "bun:test";
import { mkdir, realpath, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { startOpenCode } from "../../test-utils/opencode";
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
    // Removed with Codex quota reporting: an older Hoorse meets the same typed refusal.
    for (const method of ["accounts.preferences.get", "usage.codex.get"]) {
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
    await api.rpc(control, "projects.update", {
      projectID: session.projectID,
      icon: { override: manual, color: "red" },
    });
    expect((await projected()).icon.override).toBe(manual);
    // Native's own icon stays beside the override; the plugin discovers nothing more.
    expect((await projected()).icon.url).toBe(expected);
    await api.rpc(control, "projects.update", {
      projectID: session.projectID,
      icon: { override: "" },
    });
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
    const updated = await api.rpc(control, "projects.update", {
      projectID,
      name: "Renamed",
      icon: { color: "purple", override: "GitBranch" },
    });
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

test("projects.list leaves out a git project whose folder is gone, and not one whose folder is there", async () => {
  const service = await startOpenCode({ plugins: [improvedPlugin], config: { snapshots: false } });
  const api = requests(service);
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
    const gone = await projectIn("gone");
    expect(gone.id).not.toBe(kept.id);
    const control = join(service.root, "data/opencode-improved/control");
    await mkdir(control, { recursive: true });
    await rm(gone.directory, { recursive: true, force: true });
    // OpenCode 2.6.1 answers a bare array here, not a { data } wrapper: it still lists the folder
    // that is gone, and it is for the plugin to read the answer and leave the project out.
    const native = await service.client.project.list();
    expect(native.map((row) => row.id)).toContain(gone.id);
    const worktrees = await api.request(`/api/worktree?projectID=${gone.id}`, control);
    expect(await worktrees.json()).toEqual([
      { directory: await realpath(service.root).then((root) => join(root, "gone")) },
    ]);
    const listed = (await api.rpc(control, "projects.list", null)).map(
      (row: { id: string }) => row.id,
    );
    expect(listed).toContain(kept.id);
    expect(listed).not.toContain(gone.id);
  } finally {
    await service.stop();
  }
}, 35000);
