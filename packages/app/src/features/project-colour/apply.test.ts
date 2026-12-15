// The project-colour/image toast surface: full success is quiet, a partial write names the machines that
// refused, and no eligible host or no written host is an error toast.
//   nsh test src/features/project-colour/apply.test.ts
import { expect, test } from "nsh/test";
import { withExtFixtures } from "../../core/ext/fixtures";
import { until } from "../../core/fixtures/test-helpers";
import { toast } from "../../ui";
import { applyProjectColor } from "./index";
import { reportProjectWrite } from "./outcome";
import { projectColourCore } from "./dev/fixture";

async function pair() {
  const core = projectColourCore();
  const fixtures = withExtFixtures(core);
  await until(() => core.host("local")!.phase() === "ready" && core.host("local")!.projects().some((p) => p.name === "Rendair"), "local Rendair");
  await until(() => core.host("buildbox")!.phase() === "ready" && core.host("buildbox")!.projects().some((p) => p.name === "Rendair"), "remote Rendair");
  return { core, fixtures };
}

test("a partial write says how many machines saved and which host refused", async () => {
  const { core, fixtures } = await pair();
  fixtures.get("buildbox")!.refuseProjectUpdate = true;
  try {
    expect(await applyProjectColor(core, "Rendair", "violet")).toBe(true);
    expect(toast.current()?.message).toBe("Saved on 1 of 2 machines; Build box didn't accept it");
  } finally {
    core.dispose();
  }
});

test("no eligible host is an error toast", async () => {
  const { core } = await pair();
  try {
    expect(await applyProjectColor(core, "Nowhere", "violet")).toBe(false);
    expect(toast.current()).toMatchObject({ variant: "error" });
    expect(String(toast.current()?.message)).toContain("no connected machine");
  } finally {
    core.dispose();
  }
});

test("a connected host whose project list never loaded is named as not saved", () => {
  expect(reportProjectWrite({ hosts: [{ hostId: "buildbox", label: "Build box", written: [], failed: [], notLoaded: true }] }, "colour")).toBe(false);
  expect(toast.current()).toMatchObject({ variant: "error" });
  const message = String(toast.current()?.message);
  expect(message).toContain("Build box");
  // Alongside a host that did save, it is a partial write.
  expect(
    reportProjectWrite(
      {
        hosts: [
          { hostId: "local", label: "studio", written: ["prj_rendair"], failed: [] },
          { hostId: "buildbox", label: "Build box", written: [], failed: [], notLoaded: true },
        ],
      },
      "colour",
    ),
  ).toBe(true);
  expect(toast.current()?.message).toBe("Saved on 1 of 2 machines; Build box didn't accept it");
});

test("every eligible host refusing is an error toast naming them, and stores nothing", async () => {
  const { core, fixtures } = await pair();
  fixtures.get("local")!.refuseProjectUpdate = true;
  fixtures.get("buildbox")!.refuseProjectUpdate = true;
  try {
    expect(await applyProjectColor(core, "Rendair", "violet")).toBe(false);
    expect(toast.current()).toMatchObject({ variant: "error" });
    const message = String(toast.current()?.message);
    expect(message).toContain("studio");
    expect(message).toContain("Build box");
    expect(message).toContain("didn't accept");
    expect(fixtures.get("local")!.projectEdits.size).toBe(0);
    expect(fixtures.get("buildbox")!.projectEdits.size).toBe(0);
  } finally {
    core.dispose();
  }
});
