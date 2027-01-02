import { expect, test } from "bun:test";
import { mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { startOpenCode } from "../../test-utils/opencode";
import { improvedPlugin, repository, requests } from "../../test-utils/fixtures";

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
