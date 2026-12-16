import { expect, test } from "bun:test";
import path from "node:path";
import { startOpenCode } from "../delegation-catalog/test-server";
import { waitFor } from "../../test-utils/bun";

test("the bundled Hoorse skill and its support files load in OpenCode without a daemon", async () => {
  const server = await startOpenCode();
  try {
    let catalog: { data: { id: string; autoinvoke: boolean; content: string; path: string }[] };
    await waitFor(
      async () => {
        catalog = await server.request("/api/skill");
        expect(catalog.data.some((skill) => skill.id === "hoorse")).toBe(true);
      },
      { timeout: 10_000, interval: 50 },
    );
    const skill = catalog!.data.find((entry) => entry.id === "hoorse")!;
    expect(skill.autoinvoke).toBe(true);
    expect(skill.content).toContain("subagent");
    expect(await Bun.file(skill.path).text()).toContain(skill.content);
    // The workflow skills are no longer bundled; copy them into a skills folder to keep using them.
    for (const id of ["hoorse-advisor", "hoorse-committee", "hoorse-review-loop"])
      expect(catalog!.data.some((entry) => entry.id === id)).toBe(false);
    expect(
      await Bun.file(path.join(path.dirname(skill.path), "references/delegation.md")).text(),
    ).toContain("OpenCode");
  } finally {
    await server.stop();
  }
}, 30_000);
