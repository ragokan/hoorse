import { projectIconDataUri, projectName, projectOptions } from "../../model/projects";
import { describe, expect, test as it, test } from "nsh/test";
import { openProjectEditForm, type ProjectEditFormSnapshot } from "./editor-model";
import { each, extReady, until } from "../test-support";
import { createFixtureCore, FIXTURE_CONTROL, FOLDERS, fixtureLink, fixtureTransport } from "../../fixtures";
import { projectColorName, resolveHostProjectPresentations } from "../../model/projects";
import { testProject } from "../../fixtures/test-helpers";
import { withExtFixtures } from "../fixtures";
import { hostProjects, ProjectClearError, setProjectColor, setProjectImage } from "./store";

describe("project editor model", () => {
  const derivedName: ProjectEditFormSnapshot = {
    projectName: "grumpy-turtle",
    projectCustomName: null,
    hasCustomIcon: false,
    currentIconDataUri: "data:image/png;base64,ZGVyaXZlZA==",
  };

  const customIcon: ProjectEditFormSnapshot = {
    projectName: "Turtle",
    projectCustomName: "Turtle",
    hasCustomIcon: true,
    currentIconDataUri: "data:image/png;base64,Y3VzdG9t",
  };

  describe("project edit form model", () => {
    it("has nothing to submit until the user changes something", () => {
      expect(openProjectEditForm(derivedName).getState()).toMatchObject({
        name: "",
        canSubmit: false,
        canUseAutomatic: false,
        submission: { rename: null, icon: null },
      });
    });

    each([
      [
        "submits only the name when only the name changed",
        derivedName,
        "  Turtle  ",
        { name: "Turtle" },
      ],
      ["clears the override when the name is emptied", customIcon, "   ", { name: "" }],
      ["treats a retyped identical name as no change", customIcon, "Turtle", null],
    ])("%s", (_title, snapshot, typed, rename) => {
      const model = openProjectEditForm(snapshot);

      model.setName(typed);

      const state = model.getState();
      expect(state.submission).toEqual({ rename, icon: null });
      expect(state.canSubmit).toBe(rename !== null);
    });

    it("previews a picked image and submits it as an upload", () => {
      const model = openProjectEditForm(derivedName);

      model.setPickedImage({ fileName: "logo.png", mimeType: "image/png", data: "aW1hZ2U=" });

      expect(model.getState()).toMatchObject({
        previewDataUri: "data:image/png;base64,aW1hZ2U=",
        pickedFileName: "logo.png",
        canUseAutomatic: true,
        submission: { rename: null, icon: { type: "upload", data: "aW1hZ2U=" } },
      });
    });

    it("keeps a URL client-side and leaves the preview on the current icon", () => {
      const model = openProjectEditForm(derivedName);

      model.setImageUrl("  https://example.com  ");

      expect(model.getState()).toMatchObject({
        previewDataUri: derivedName.currentIconDataUri,
        pickedFileName: null,
        submission: { icon: { type: "url", url: "https://example.com" } },
      });
    });

    it("falls back to the earlier pick when the URL box is emptied", () => {
      const model = openProjectEditForm(derivedName);
      model.setPickedImage({ fileName: "logo.png", mimeType: "image/png", data: "aW1hZ2U=" });

      model.setImageUrl("https://example.com");
      expect(model.getState().submission.icon).toEqual({
        type: "url",
        url: "https://example.com",
      });

      model.setImageUrl("");
      expect(model.getState().submission.icon).toEqual({ type: "upload", data: "aW1hZ2U=" });
    });

    it("resets a stored custom icon back to automatic", () => {
      const model = openProjectEditForm(customIcon);

      expect(model.getState().canUseAutomatic).toBe(true);

      model.useAutomaticIcon();

      expect(model.getState()).toMatchObject({
        previewDataUri: null,
        canUseAutomatic: false,
        submission: { rename: null, icon: { type: "automatic" } },
      });
    });

    it("discards a pick without asking the daemon for an icon it already has", () => {
      const model = openProjectEditForm(derivedName);
      model.setPickedImage({ fileName: "logo.png", mimeType: "image/png", data: "aW1hZ2U=" });

      model.useAutomaticIcon();

      expect(model.getState()).toMatchObject({
        previewDataUri: derivedName.currentIconDataUri,
        canSubmit: false,
        submission: { rename: null, icon: null },
      });
    });

    it("clears the URL box when the user falls back to automatic", () => {
      const model = openProjectEditForm(customIcon);
      model.setImageUrl("https://example.com");
      const before = model.getState().urlResetKey;

      model.useAutomaticIcon();

      expect(model.getState().urlResetKey).not.toBe(before);
    });

    it("submits both fields together when both changed", () => {
      const model = openProjectEditForm(customIcon);

      model.setName("Renamed");
      model.setPickedImage({ fileName: "logo.png", mimeType: "image/png", data: "aW1hZ2U=" });

      expect(model.getState().submission).toEqual({
        rename: { name: "Renamed" },
        icon: { type: "upload", data: "aW1hZ2U=" },
      });
    });

    it("clears stale upload and URL drafts after an immediate pick", () => {
      const model = openProjectEditForm(derivedName);
      model.setPickedImage({ fileName: "logo.png", mimeType: "image/png", data: "aW1hZ2U=" });
      model.setImageUrl("https://example.com/icon.png");
      const before = model.getState().urlResetKey;
      expect(model.getState().canSubmit).toBe(true);

      model.clearImageDraft();

      expect(model.getState()).toMatchObject({
        previewDataUri: derivedName.currentIconDataUri,
        pickedFileName: null,
        canSubmit: false,
        submission: { rename: null, icon: null },
      });
      expect(model.getState().urlResetKey).not.toBe(before);
    });

    it("drops a submit failure as soon as the user edits again", () => {
      const model = openProjectEditForm(derivedName);
      model.setError({ scope: "icon", message: "Enter a valid website or image URL" });

      expect(model.getState().error).toMatchObject({ scope: "icon" });

      model.setImageUrl("https://example.com");

      expect(model.getState().error).toBeNull();
    });
  });

  it("uses native image overrides and falls back from glyph overrides", () => {
    expect(projectIconDataUri({ icon: { override: "data:image/png;base64,aW1hZ2U=" } })).toBe(
      "data:image/png;base64,aW1hZ2U=",
    );
    // OpenCode's precedence: picked image, then a picked colour (the detected icon stays hidden), then the icon.
    expect(projectIconDataUri({ icon: { override: "data:image/png;base64,aW1hZ2U=", color: "violet" } })).toBe(
      "data:image/png;base64,aW1hZ2U=",
    );
    expect(projectIconDataUri({ icon: { color: "violet", url: "https://example.com/icon.png" } })).toBeNull();
    expect(
      projectIconDataUri({ icon: { override: "folder", url: "https://example.com/icon.png" } }),
    ).toBe("https://example.com/icon.png");
    expect(projectIconDataUri({ icon: { override: "folder" } })).toBeNull();
  });

  it("excludes the plugin control folder and hidden projects from selectable projects", () => {
    const projects = [
      { id: "control", canonical: "/state/control" },
      { id: "hidden", canonical: "/repo" },
      { id: "visible", canonical: "C:\\work\\repo\\" },
    ];
    expect(projectOptions(projects, "/state/control").map((item) => item.id)).toEqual([
      "hidden",
      "visible",
    ]);
    expect(projectOptions(projects, "/state/control", ["hidden"]).map((item) => item.id)).toEqual([
      "visible",
    ]);
    expect(projectName({ ...projects[2], name: "" })).toBe("repo");
    expect(projectName({ ...projects[2], name: "Custom" })).toBe("Custom");
  });

  it("excludes the control directory when a late native catalog lists it as a sandbox", () => {
    const projects = [
      { id: "visible", canonical: "/repo", sandboxes: ["/repo/worktree", "/state/control"] },
      { id: "control", canonical: "/state/control", sandboxes: [] },
    ];
    expect(projectOptions(projects, "/state/control")).toEqual([
      { id: "visible", canonical: "/repo", sandboxes: ["/repo/worktree"] },
    ]);
    expect(projects[0]!.sandboxes).toEqual(["/repo/worktree", "/state/control"]);
  });
});

async function rendairCore() {
  const core = createFixtureCore({ streamDelayMs: 1 });
  const fixtures = withExtFixtures(core);
  const local = core.host("local")!;
  const remote = core.host("buildbox")!;
  await until(() => local.phase() === "ready", "the local fixture host to sync");
  await until(() => remote.link.status() === "offline", "the remote fixture's first sync to settle");
  fixtureTransport(core, "local").data.projects.push(testProject("prj_rendair", "/Users/demo/code/rendair", "Rendair"));
  await local.retryProjects();
  fixtureTransport(core, "buildbox").data.projects.push(testProject("prj_rendair_remote", "/home/ci/rendair", "Rendair"));
  fixtureLink(core, "buildbox").setStatus("online");
  await until(
    () => remote.phase() === "ready" && remote.projects().some((row) => row.id === "prj_rendair_remote"),
    "the remote fixture host to list Rendair",
  );
  return { core, fixtures, local, remote };
}

describe("project colour sync", () => {
  test("a colour or image pick writes every connected host, a colour clears the image, Default clears both, offline is skipped", async () => {
    const { core, fixtures, local, remote } = await rendairCore();

    // A pick on one host goes to both hosts' same-named project, through projects.update, verified by re-reading.
    const picked = await setProjectColor(core, "Rendair", "violet");
    expect(picked.hosts.map((host) => host.hostId).sort()).toEqual(["buildbox", "local"]);
    expect(picked.hosts.find((host) => host.hostId === "local")).toMatchObject({ written: ["prj_rendair"], failed: [] });
    expect(picked.hosts.find((host) => host.hostId === "buildbox")).toMatchObject({ written: ["prj_rendair_remote"], failed: [] });
    const pickedColor = fixtures.get("local")!.projectEdits.get("prj_rendair")?.icon?.color;
    expect(pickedColor).toMatch(/^violet@\d+$/);
    // The same stamp goes to every host in one pick.
    expect(fixtures.get("buildbox")!.projectEdits.get("prj_rendair_remote")?.icon?.color).toBe(pickedColor);
    await until(() => projectColorName(local.projects().find((row) => row.id === "prj_rendair")?.icon?.color) === "violet", "the local project to re-read");
    await until(() => projectColorName(remote.projects().find((row) => row.id === "prj_rendair_remote")?.icon?.color) === "violet", "the remote project to re-read");
    expect(resolveHostProjectPresentations(core.hosts()).get("rendair")?.color).toBe("violet");

    // A picked image goes into icon.override on both hosts; it wins over the colour in the icon.
    const image = "data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%2F%3E";
    const imageWrite = await setProjectImage(core, "Rendair", image);
    expect(imageWrite.hosts.map((host) => host.hostId).sort()).toEqual(["buildbox", "local"]);
    expect(fixtures.get("local")!.projectEdits.get("prj_rendair")?.icon?.override).toBe(image);
    expect(fixtures.get("buildbox")!.projectEdits.get("prj_rendair_remote")?.icon?.override).toBe(image);
    const imageColor = fixtures.get("local")!.projectEdits.get("prj_rendair")?.icon?.color;
    expect(imageColor).toMatch(/^image@\d+$/);
    expect(fixtures.get("buildbox")!.projectEdits.get("prj_rendair_remote")?.icon?.color).toBe(imageColor);
    await until(() => projectIconDataUri(local.projects().find((row) => row.id === "prj_rendair")!) === image, "the local image to re-read");
    await until(() => projectIconDataUri(remote.projects().find((row) => row.id === "prj_rendair_remote")!) === image, "the remote image to re-read");
    const resolvedImage = resolveHostProjectPresentations(core.hosts()).get("rendair")!;
    expect(resolvedImage.image).toBe(image);
    expect(resolvedImage.color).toBeUndefined();

    // A colour pick clears the image on both hosts: clear every family member's override first, then set the colour.
    const recoloured = await setProjectColor(core, "Rendair", "sky");
    expect(recoloured.hosts.map((host) => host.hostId).sort()).toEqual(["buildbox", "local"]);
    expect(fixtures.get("local")!.projectEdits.get("prj_rendair")?.icon?.override).toBe("");
    expect(fixtures.get("buildbox")!.projectEdits.get("prj_rendair_remote")?.icon?.override).toBe("");
    expect(fixtures.get("local")!.projectEdits.get("prj_rendair")?.icon?.color).toMatch(/^sky@\d+$/);
    await until(() => projectColorName(local.projects().find((row) => row.id === "prj_rendair")?.icon?.color) === "sky", "the local colour to switch");
    await until(() => !projectIconDataUri(local.projects().find((row) => row.id === "prj_rendair")!), "the local image to clear");

    // Default clears icon.color and icon.override on both hosts and returns the project to its name-derived colour.
    const cleared = await setProjectColor(core, "Rendair", null);
    expect(cleared.hosts.map((host) => host.hostId).sort()).toEqual(["buildbox", "local"]);
    expect(fixtures.get("local")!.projectEdits.get("prj_rendair")?.icon?.color).toMatch(/^default@\d+$/);
    expect(fixtures.get("local")!.projectEdits.get("prj_rendair")?.icon?.override).toBe("");
    expect(fixtures.get("buildbox")!.projectEdits.get("prj_rendair_remote")?.icon?.color).toBe(
      fixtures.get("local")!.projectEdits.get("prj_rendair")?.icon?.color,
    );
    expect(fixtures.get("buildbox")!.projectEdits.get("prj_rendair_remote")?.icon?.override).toBe("");
    await until(() => !projectColorName(local.projects().find((row) => row.id === "prj_rendair")?.icon?.color), "the local colour to clear");
    await until(() => !projectColorName(remote.projects().find((row) => row.id === "prj_rendair_remote")?.icon?.color), "the remote colour to clear");
    expect(resolveHostProjectPresentations(core.hosts()).get("rendair")?.color).toBeUndefined();

    // An offline host is skipped without error; the connected host still gets its write.
    fixtureLink(core, "buildbox").setStatus("offline");
    await until(() => !remote.connected(), "the remote host to go offline");
    const offline = await setProjectColor(core, "Rendair", "teal");
    expect(offline.hosts.map((host) => host.hostId)).toEqual(["local"]);
    expect(offline.hosts[0]).toMatchObject({ written: ["prj_rendair"], failed: [] });
    expect(fixtures.get("local")!.projectEdits.get("prj_rendair")?.icon?.color).toMatch(/^teal@\d+$/);
    expect(fixtures.get("buildbox")!.projectEdits.get("prj_rendair_remote")?.icon?.color).toMatch(/^default@\d+$/);
    core.dispose();
  });

  test("a refusal on one project and one host is recorded per host and per project", async () => {
    const { core, fixtures, local } = await rendairCore();
    fixtureTransport(core, "local").data.projects.push(testProject("prj_rendair_other", "/Users/demo/code/rendair-other", "Rendair"));
    await local.retryProjects();
    fixtures.get("local")!.refuseProjectUpdate = (projectID) => projectID === "prj_rendair_other";

    const result = await setProjectColor(core, "Rendair", "violet");
    const localOutcome = result.hosts.find((host) => host.hostId === "local")!;
    expect([...localOutcome.written].sort()).toEqual(["prj_rendair"]);
    expect([...localOutcome.failed].sort()).toEqual(["prj_rendair_other"]);
    const remoteOutcome = result.hosts.find((host) => host.hostId === "buildbox")!;
    expect(remoteOutcome.written).toEqual(["prj_rendair_remote"]);
    expect(remoteOutcome.failed).toEqual([]);
    expect(fixtures.get("local")!.projectEdits.get("prj_rendair")?.icon?.color).toMatch(/^violet@\d+$/);
    expect(fixtures.get("local")!.projectEdits.has("prj_rendair_other")).toBe(false);
    core.dispose();
  });

  test("no connected host listing the project yields no eligible host", async () => {
    const { core } = await rendairCore();
    expect((await setProjectColor(core, "Nowhere", "violet")).hosts).toEqual([]);
    core.dispose();
  });

  test("a clear here beats an offline host's older cached colour and image, with no automatic write there", async () => {
    const { core, fixtures, local, remote } = await rendairCore();
    const image = "data:image/png;base64,AAAA";
    for (const [host, id] of [["local", "prj_rendair"], ["buildbox", "prj_rendair_remote"]] as const) {
      const row = fixtureTransport(core, host).data.projects.find((project) => project.id === id)!;
      row.icon = { color: "red", override: image };
      row.time = { created: 1, updated: 100, active: 100 };
    }
    fixtureLink(core, "buildbox").setStatus("offline");
    await until(() => !remote.connected(), "the remote host to go offline");
    await local.retryProjects();

    const cleared = await setProjectColor(core, "Rendair", null);
    expect(cleared.hosts.map((host) => host.hostId)).toEqual(["local"]);
    await until(
      () => local.projects().find((row) => row.id === "prj_rendair")?.icon?.color?.startsWith("default@") === true,
      "the local project to re-read the clear",
    );
    expect(resolveHostProjectPresentations(core.hosts()).get("rendair")?.color).toBeUndefined();
    const presentation = resolveHostProjectPresentations(core.hosts()).get("rendair")!;
    expect(presentation.color).toBeUndefined();
    expect(presentation.image).toBeNull();
    expect(fixtures.get("buildbox")!.projectEdits.size).toBe(0);
    core.dispose();
  });

  test("a pick waits for a connected host whose project list is still loading, then writes", async () => {
    const core = createFixtureCore({ streamDelayMs: 1, offlineHost: false });
    const fixtures = withExtFixtures(core);
    const local = core.host("local")!;
    await until(() => local.phase() === "ready", "the local fixture host to sync");
    fixtureTransport(core, "local").data.projects.push(testProject("prj_rendair", "/Users/demo/code/rendair", "Rendair"));
    await local.retryProjects();
    let loading = true;
    const original = local.foldersLoading;
    Object.defineProperty(local, "foldersLoading", { configurable: true, value: () => loading });
    const started = Date.now();
    setTimeout(() => {
      loading = false;
    }, 80);
    const result = await setProjectColor(core, "Rendair", "violet");
    expect(Date.now() - started).toBeGreaterThanOrEqual(60);
    expect(result.hosts.find((host) => host.hostId === "local")).toMatchObject({ written: ["prj_rendair"], failed: [] });
    expect(result.hosts.find((host) => host.hostId === "local")?.notLoaded).toBeUndefined();
    expect(fixtures.get("local")!.projectEdits.get("prj_rendair")?.icon?.color).toMatch(/^violet@\d+$/);
    Object.defineProperty(local, "foldersLoading", { configurable: true, value: original });
    core.dispose();
  });

  test("a connected host whose project list never loads is named notLoaded after the 5 s wait", async () => {
    const core = createFixtureCore({ streamDelayMs: 1, offlineHost: false });
    const fixtures = withExtFixtures(core);
    const local = core.host("local")!;
    await until(() => local.phase() === "ready", "the local fixture host to sync");
    fixtureTransport(core, "local").data.projects.push(testProject("prj_rendair", "/Users/demo/code/rendair", "Rendair"));
    await local.retryProjects();
    Object.defineProperty(local, "foldersLoading", { configurable: true, value: () => true });
    const started = Date.now();
    const result = await setProjectColor(core, "Rendair", "violet");
    expect(Date.now() - started).toBeGreaterThanOrEqual(4900);
    expect(result.hosts).toEqual([{ hostId: "local", label: "studio", written: [], failed: [], notLoaded: true }]);
    expect(fixtures.get("local")!.projectEdits.size).toBe(0);
    core.dispose();
  });

  test("a colour pick clears inherited images on every member of a folded family, then sets the colour", async () => {
    const core = createFixtureCore({ streamDelayMs: 1 });
    const fixtures = withExtFixtures(core);
    const local = core.host("local")!;
    await until(() => local.phase() === "ready", "the local fixture host to sync");
    const image = "data:image/png;base64,AAAA";
    const directory = "/Users/demo/code/rendair";
    fixtureTransport(core, "local").data.projects.push(
      { ...testProject("prj_rendair_a", directory, "Rendair"), time: { created: 1, updated: 100, active: 300 }, icon: { override: image } },
      { ...testProject("prj_rendair_b", directory, "Rendair"), time: { created: 1, updated: 100, active: 100 }, icon: { override: image } },
    );
    await local.retryProjects();

    const result = await setProjectColor(core, "Rendair", "sky");
    expect(result.hosts.find((host) => host.hostId === "local")).toMatchObject({ written: ["prj_rendair_a"], failed: [] });
    expect(fixtures.get("local")!.projectEdits.get("prj_rendair_a")?.icon?.override).toBe("");
    expect(fixtures.get("local")!.projectEdits.get("prj_rendair_b")?.icon?.override).toBe("");
    expect(fixtures.get("local")!.projectEdits.get("prj_rendair_a")?.icon?.color).toMatch(/^sky@\d+$/);
    await until(() => projectColorName(local.projects().find((row) => row.id === "prj_rendair_a")?.icon?.color) === "sky", "the folded project to re-read the colour");
    core.dispose();
  });

  test("a colour pick does not PATCH family rows with no image override", async () => {
    const core = createFixtureCore({ streamDelayMs: 1 });
    const fixtures = withExtFixtures(core);
    const local = core.host("local")!;
    await until(() => local.phase() === "ready", "the local fixture host to sync");
    const directory = "/Users/demo/code/rendair";
    fixtureTransport(core, "local").data.projects.push(
      { ...testProject("prj_rendair_a", directory, "Rendair"), time: { created: 1, updated: 100, active: 300 } },
      { ...testProject("prj_rendair_b", directory, "Rendair"), time: { created: 1, updated: 100, active: 100 } },
    );
    await local.retryProjects();
    const result = await setProjectColor(core, "Rendair", "sky");
    expect(result.hosts.find((host) => host.hostId === "local")).toMatchObject({ written: ["prj_rendair_a"], failed: [] });
    expect(fixtures.get("local")!.projectEdits.get("prj_rendair_a")?.icon?.color).toMatch(/^sky@\d+$/);
    expect(fixtures.get("local")!.projectEdits.has("prj_rendair_b")).toBe(false);
    core.dispose();
  });
});

describe("projects store", () => {
  describe("projects", () => {
    test("lists projects but the control folder, and hides one", async () => {
      const { core, host, ext } = await extReady();
      const projects = hostProjects(host);
      const ids = () => projects.visible().map((project) => project.id);
      expect(ids()).toContain("prj_aurora");
      expect(projects.visible().some((project) => project.canonical === FIXTURE_CONTROL)).toBe(false);
      await projects.hide("prj_harbor");
      expect(ext.hidden.projectIDs).toEqual(["prj_harbor"]);
      expect(ids()).not.toContain("prj_harbor");
      await projects.unhide({ projectID: "prj_harbor", directory: FOLDERS.harbor });
      expect(ext.hidden.projectIDs).toEqual([]);
      expect(ids()).toContain("prj_harbor");
      core.dispose();
    });

    test("renames and clears, verifying by re-reading the list", async () => {
      const { core, host, ext } = await extReady();
      const projects = hostProjects(host);
      const aurora = host.projects().find((project) => project.id === "prj_aurora")!;
      await projects.set(aurora, { name: "Aurora Web" });
      expect(ext.projectEdits.get("prj_aurora")).toEqual({ name: "Aurora Web" });
      await projects.clear(aurora, ["name", "color"]);
      await projects.submitEdit(aurora, { rename: { name: "Aurora 2" }, icon: null });
      expect(ext.projectEdits.get("prj_aurora")?.name).toBe("Aurora 2");
      await expect(
        projects.submitEdit(aurora, { rename: null, icon: { type: "url", url: "https://example.com" } }),
      ).rejects.toThrow("Choosing an icon is not available here.");
      await projects.submitEdit(
        aurora,
        { rename: null, icon: { type: "upload", data: "AAAA" } },
        { acquireIcon: async () => ({ override: "data:image/png;base64,AAAA" }) },
      );
      expect(ext.projectEdits.get("prj_aurora")?.icon?.override).toBe("data:image/png;base64,AAAA");
      expect(new ProjectClearError(["override"], true).message).toBe("Not fully cleared: icon.");
      core.dispose();
    });
  });
});
