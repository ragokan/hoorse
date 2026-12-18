import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { planOwnership } from "./ownership";

const ROOT = "/fixture/agents";
const people = {
  access: { team: "household.cloudflareaccess.com", aud: ["aud"] },
  local: "alex",
  people: [
    { id: "alex", name: "Alex", seesAll: true },
    { id: "sam", name: "Sam" },
    { id: "robin", name: "Robin" },
    { id: "bot", name: "Test (fixture)" },
  ],
};
const agents = {
  agents: {
    [`${ROOT}/garden`]: {
      private: false,
      sharedWith: ["alex", "sam"],
      mainSessionId: "ses_garden",
    },
    [`${ROOT}/health-sam`]: { private: true, sharedWith: ["sam", "alex"] },
    [`${ROOT}/jobs-alex`]: { private: true, sharedWith: ["alex"] },
    [`${ROOT}/school`]: { private: false, sharedWith: ["robin"] },
    [`${ROOT}/test-bot`]: { private: false, sharedWith: ["bot"] },
  },
};

test("each agent gets its first listed person as owner; only a private one keeps its other people", () => {
  const plan = planOwnership({
    agents,
    people,
    folders: [`${ROOT}/notes`],
    owners: { [`${ROOT}/test-bot`]: "alex" },
  });
  expect(plan.agents.agents).toEqual({
    [`${ROOT}/garden`]: { owner: "alex", sharedWith: [], mainSessionId: "ses_garden" },
    [`${ROOT}/health-sam`]: { owner: "sam", sharedWith: ["alex"] },
    [`${ROOT}/jobs-alex`]: { owner: "alex", sharedWith: [] },
    [`${ROOT}/notes`]: { owner: "alex", sharedWith: [] },
    [`${ROOT}/school`]: { owner: "robin", sharedWith: [] },
    [`${ROOT}/test-bot`]: { owner: "alex", sharedWith: [] },
  });
  expect((plan.people.people as object[]).every((person) => !("seesAll" in person))).toBe(true);
  expect(plan.changed).toBe(true);
  expect(plan.report).toContain(
    "garden: owner alex, shared with [] (was everyone's, listed [alex, sam])",
  );
  expect(plan.report).toContain(
    "sam: 5 → 1 agents; now [health-sam]; no longer [garden, notes, school, test-bot]",
  );
  expect(plan.report).toContain(
    "alex: 6 → 5 agents; now [garden, health-sam, jobs-alex, notes, test-bot]; no longer [school]",
  );
  // A second run over its own output changes nothing.
  const again = planOwnership({
    agents: plan.agents,
    people: plan.people,
    folders: [`${ROOT}/notes`],
  });
  expect(again.changed).toBe(false);
  expect(again.agents).toEqual(plan.agents);
});

test("an owner must be one of the people and name an agent", () => {
  expect(() =>
    planOwnership({ agents, people, folders: [], owners: { [`${ROOT}/garden`]: "nobody" } }),
  ).toThrow(/not one of the people/);
  expect(() =>
    planOwnership({ agents, people, folders: [], owners: { [`${ROOT}/missing`]: "alex" } }),
  ).toThrow(/no agent/);
});

test("the command is a dry run until --apply, which backs both files up first", async () => {
  const root = await mkdtemp(join(tmpdir(), "trustme-ownership-"));
  try {
    await mkdir(join(root, "daemon"), { recursive: true });
    await mkdir(join(root, "agents", "garden"), { recursive: true });
    const before = JSON.stringify({
      agents: { [join(root, "agents", "garden")]: { private: false, sharedWith: ["sam"] } },
    });
    await writeFile(join(root, "daemon", "agents.json"), before);
    await writeFile(join(root, "daemon", "people.json"), JSON.stringify(people));
    const run = (...args: string[]) =>
      Bun.spawnSync(["bun", join(import.meta.dir, "ownership.ts"), "--root", root, ...args], {
        stderr: "pipe",
      });
    const dry = run();
    expect(dry.exitCode).toBe(0);
    expect(dry.stdout.toString()).toContain("dry run");
    expect(await readFile(join(root, "daemon", "agents.json"), "utf8")).toBe(before);
    const applied = run("--apply");
    expect(applied.exitCode).toBe(0);
    const saved = JSON.parse(await readFile(join(root, "daemon", "agents.json"), "utf8"));
    expect(saved.agents[join(root, "agents", "garden")]).toEqual({ owner: "sam", sharedWith: [] });
    expect((await stat(join(root, "daemon", "agents.json"))).mode & 0o777).toBe(0o600);
    const [backup] = await readdir(join(root, "staging"));
    expect(await readFile(join(root, "staging", backup!, "agents.json"), "utf8")).toBe(before);
    expect(run("--apply").stdout.toString()).toContain("nothing to change");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
