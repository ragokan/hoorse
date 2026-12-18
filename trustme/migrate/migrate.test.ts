import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import {
  buildPlan,
  CHAT_PROVIDERS,
  createScheduleAutomation,
  mapModel,
  parseAppearance,
} from "./plan";
import { formatPlan, readHostConfig, runMigration } from "./migrate";
import { hasLucideIcon, LUCIDE_ICON_NAMES, lucideIconSvg, renderLucideIconPng } from "./icons";

const FIXTURE_SLUGS = [
  "health-alex",
  "health-sam",
  "jobs-alex",
  "mail-sam",
  "test-bot",
  "study-robin",
  "image-robin",
] as const;

const TOOLS = {
  none: JSON.stringify({
    bash: false,
    browser: { enabled: false },
    web: true,
    google: { gmail: false, calendar: false },
    codeMode: false,
    imageGeneration: false,
    agents: [],
  }),
  all: JSON.stringify({
    bash: true,
    browser: { enabled: true },
    web: true,
    google: { gmail: true, calendar: true },
    codeMode: true,
    imageGeneration: true,
    agents: [],
  }),
};

function write(path: string, content: string | Buffer): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, content);
}

interface FixtureOptions {
  root: string;
  privateMap: Record<string, boolean>;
}

function createAgentFolder(fixture: FixtureOptions, slug: string, instructions: string): void {
  const dir = join(fixture.root, "source", "agents", slug);
  write(join(dir, "AGENTS.md"), instructions);
  write(join(dir, "CLAUDE.md"), "@AGENTS.md\n");
  write(join(dir, "memory", "MEMORY.md"), "# Memory\n\n- first fact\n- second fact\n");
  if (slug === "health-sam") write(join(dir, "memory", "topic.md"), "# Topic\n- third fact\n");
  write(join(dir, "files", "uploads", "note.txt"), `upload for ${slug}\n`);
  write(join(dir, "inbox", ".keep"), "");
  write(join(dir, "scripts", "help.sh"), "#!/bin/sh\necho help\n");
  write(join(dir, ".claude", "skills", "demo", "SKILL.md"), "# Demo skill\n");
  write(join(dir, ".claude", "CLAUDE.md"), "# Memory index\n");
}

function createFixtureDb(fixture: FixtureOptions): string {
  const snapshot = join(fixture.root, "snapshot.sqlite");
  const db = new Database(snapshot);
  db.exec(`
    create table users (id text primary key, email text, common_name text, name text not null, role text not null, avatar text);
    create table agents (id text primary key, slug text unique not null, name text not null, avatar text, owner_ids text not null,
      model text not null, engine text not null, tools_json text not null, permission_mode text not null, compact_window integer not null default 600000,
      max_subagents integer not null default 4, created_at integer not null, appearance_json text, effort text not null default 'high',
      google_confirms_by text, archived_at integer);
    create table schedules (id text primary key, agent_id text not null, name text not null, prompt text not null, spec_json text not null,
      timezone text not null, active integer not null default 1, missed_policy text not null, limit_policy text not null, run_in text not null,
      created_by text not null, next_run_at integer, last_run_id text, created_at integer not null default 0, revision integer not null default 1,
      agent_constrained integer not null default 0, interval_anchor_at integer not null default 0, last_started_at integer,
      source_thread_id text, temporary integer not null default 0, expires_at integer, acting_user_id text);
    create table user_instructions (user_id text not null, revision integer not null, body text not null, updated_by_name text not null,
      updated_at integer not null, primary key (user_id, revision));
  `);
  const insertUser = db.prepare(
    "insert into users (id, email, common_name, name, role, avatar) values (?, ?, ?, ?, ?, ?)",
  );
  insertUser.run("u-alex", "alex@example.test", null, "Alex", "admin", "avatars/alex.jpg");
  insertUser.run("u-sam", "sam@example.test", null, "Sam", "member", "avatars/sam.png");
  insertUser.run("u-robin", "robin@example.test", null, "Robin", "member", null);
  insertUser.run("u-service", null, "svc-fixture.access", "Test (fixture)", "member", null);
  const insertAgent = db.prepare(
    "insert into agents (id, slug, name, avatar, owner_ids, model, engine, tools_json, permission_mode, compact_window, max_subagents, created_at, appearance_json, effort, google_confirms_by, archived_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  const agents = [
    [
      "a1",
      "health-alex",
      "Health - Alex",
      ["u-alex"],
      "claude-opus-5-5",
      "claude",
      "high",
      300000,
      4,
      { color: "#38bdf8", icon: { kind: "lucide", name: "heart-pulse" } },
      null,
      TOOLS.all.replace('"agents":[]', '"agents":[]'),
    ],
    [
      "a2",
      "health-sam",
      "Health - Sam",
      ["u-sam", "u-alex"],
      "google:gemini-4-neon",
      "aisdk",
      "high",
      300000,
      4,
      { color: "#9575db", icon: { kind: "lucide", name: "heart-pulse" } },
      null,
      JSON.stringify({
        bash: false,
        browser: { enabled: false },
        web: true,
        google: { gmail: false, calendar: false },
        imageGeneration: true,
        agents: [],
      }),
    ],
    [
      "a3",
      "jobs-alex",
      "Trip Research",
      ["u-alex"],
      "claude-opus-5-5",
      "claude",
      "xhigh",
      650000,
      4,
      { color: "#57a65f", icon: { kind: "lucide", name: "briefcase" } },
      "u-alex",
      JSON.stringify({
        bash: true,
        browser: { enabled: true },
        web: true,
        google: { gmail: true, calendar: false },
        codeMode: true,
        imageGeneration: false,
        agents: ["a4"],
      }),
    ],
    [
      "a4",
      "mail-sam",
      "Post Sorter",
      ["u-alex"],
      "claude-opus-5-5",
      "claude",
      "high",
      300000,
      4,
      { color: "#e36d55", icon: { kind: "lucide", name: "mail" } },
      "u-alex",
      JSON.stringify({
        bash: false,
        browser: { enabled: true },
        web: true,
        google: { gmail: true, calendar: true },
        codeMode: true,
        imageGeneration: false,
        agents: ["a3"],
      }),
    ],
    [
      "a5",
      "test-bot",
      "Test – Bot",
      ["u-service"],
      "azure:gpt-6.2-sol",
      "aisdk",
      "high",
      300000,
      1,
      { color: "#e85c7e", icon: { kind: "lucide", name: "bot" } },
      null,
      JSON.stringify({
        bash: false,
        browser: { enabled: false },
        web: true,
        google: { gmail: false, calendar: false },
        codeMode: false,
        imageGeneration: false,
        agents: [],
      }),
    ],
    [
      "a6",
      "study-robin",
      "Study – Robin",
      ["u-robin"],
      "opus",
      "claude",
      "high",
      300000,
      1,
      { color: "#dd9a38", icon: { kind: "lucide", name: "graduation-cap" } },
      null,
      TOOLS.none,
    ],
    [
      "a7",
      "image-robin",
      "Picture Maker",
      ["u-alex", "u-sam"],
      "claude-sonnet-5-5",
      "claude",
      "high",
      300000,
      4,
      { color: "#3ba88a", icon: { kind: "lucide", name: "bot" } },
      null,
      TOOLS.all.replace('"agents":[]', '"agents":[]'),
    ],
  ] as const;
  let createdAt = 1;
  for (const [
    id,
    slug,
    name,
    owners,
    model,
    engine,
    effort,
    compact,
    maxSub,
    appearance,
    confirmsBy,
    tools,
  ] of agents) {
    insertAgent.run(
      id,
      slug,
      name,
      null,
      JSON.stringify(owners),
      model,
      engine,
      tools,
      "default",
      compact,
      maxSub,
      createdAt++,
      JSON.stringify(appearance),
      effort,
      confirmsBy,
      null,
    );
    const instructions = `# ${name} – instructions\n\nBe helpful to the household.\n`;
    createAgentFolder(fixture, slug, instructions);
  }
  // image-robin gets the full tool set to exercise every allow rule.
  db.prepare("update agents set tools_json = ? where slug = 'image-robin'").run(TOOLS.all);
  db.prepare("update agents set tools_json = ? where slug = 'health-alex'").run(
    JSON.stringify({
      bash: true,
      browser: { enabled: true },
      web: true,
      google: { gmail: false, calendar: false },
      codeMode: true,
      imageGeneration: false,
      agents: [],
    }),
  );
  db.prepare(
    "insert into schedules (id, agent_id, name, prompt, spec_json, timezone, active, missed_policy, limit_policy, run_in, created_by, temporary, revision, agent_constrained, interval_anchor_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(
    "sched-1",
    "a4",
    "Mail pass daily at 09:00",
    "Do the daily mail pass.",
    JSON.stringify({ type: "cron", cron: "0 9 * * *" }),
    "Europe/Istanbul",
    0,
    "run-once",
    "wait",
    "main",
    "agent",
    0,
    1,
    1,
    0,
  );
  db.prepare(
    "insert into user_instructions (user_id, revision, body, updated_by_name, updated_at) values (?, ?, ?, ?, ?)",
  ).run("u-robin", 1, "Old instruction.", "Alex", 1);
  db.prepare(
    "insert into user_instructions (user_id, revision, body, updated_by_name, updated_at) values (?, ?, ?, ?, ?)",
  ).run("u-robin", 2, "Latest instruction for Robin.", "Alex", 2);
  db.close();
  write(
    join(fixture.root, "source", "config", "config.json"),
    JSON.stringify({ accessTeam: "fixture", accessAud: "aud-fixture" }),
  );
  write(
    join(fixture.root, "source", "avatars", "alex.jpg"),
    Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]),
  );
  write(
    join(fixture.root, "source", "avatars", "sam.png"),
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 4, 5, 6]),
  );
  const configFile = join(fixture.root, "host-config.json");
  write(configFile, JSON.stringify({ private: fixture.privateMap }));
  return snapshot;
}

function makeFixture(
  privateMap: Record<string, boolean>,
): FixtureOptions & { snapshot: string; configFile: string; targetRoot: string } {
  const root = mkdtempSync(join(tmpdir(), "trustme-migrate-fixture-"));
  const fixture = { root, privateMap } as FixtureOptions;
  const snapshot = createFixtureDb(fixture);
  const configFile = join(root, "host-config.json");
  write(configFile, JSON.stringify({ private: privateMap }));
  return { ...fixture, snapshot, configFile, targetRoot: join(root, "target") };
}

function pruneFixture(root: string): void {
  rmSync(root, { recursive: true, force: true });
}

interface FileState {
  hash: string;
  mode: number;
  mtimeMs: number;
}

function snapshotTree(root: string): Record<string, FileState> {
  const out: Record<string, FileState> = {};
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(path);
        continue;
      }
      const info = statSync(path);
      out[relative(root, path)] = {
        hash: createHash("sha256").update(readFileSync(path)).digest("hex"),
        mode: info.mode & 0o777,
        mtimeMs: info.mtimeMs,
      };
    }
  };
  walk(root);
  return out;
}

function rule(
  permissions: Array<{ action: string; resource: string; effect: string }>,
  action: string,
  resource = "*",
) {
  return permissions
    .toReversed()
    .find((item) => item.action === action && item.resource === resource)?.effect;
}

test("model, person and permission mappings follow the migration contract", () => {
  expect(mapModel("claude", "claude-opus-5-5", "high")).toBe("claude-agent/claude-opus-5-5#high");
  expect(mapModel("claude", "claude-opus-5-5", "xhigh")).toBe("claude-agent/claude-opus-5-5#xhigh");
  expect(mapModel("claude", "opus", "high")).toBe("claude-agent/claude-opus-5-5#high");
  expect(mapModel("claude", "claude-sonnet-5-5", "high")).toBe(
    "claude-agent/claude-sonnet-5-5#high",
  );
  expect(mapModel("aisdk", "google:gemini-4-neon", "high")).toBe("google/gemini-4-neon");
  expect(mapModel("aisdk", "azure:gpt-6.2-sol", "high")).toBe(
    "claude-agent/claude-sonnet-5-5#high",
  );
  expect(() => mapModel("aisdk", "azure:gpt-other", "high")).toThrow(/no azure provider/);
  expect(() => mapModel("aisdk", "no-colon", "high")).toThrow();
  expect(() => mapModel("unknown", "x", "high")).toThrow();
  expect(
    parseAppearance(
      JSON.stringify({ color: "#38bdf8", icon: { kind: "lucide", name: "heart-pulse" } }),
    ),
  ).toEqual({
    color: "#38bdf8",
    icon: { kind: "lucide", name: "heart-pulse" },
  });
  expect(() => parseAppearance(null)).toThrow();
  expect(hasLucideIcon("heart-pulse")).toBe(true);
  expect(hasLucideIcon("not-an-icon")).toBe(false);
  for (const name of LUCIDE_ICON_NAMES) {
    expect(lucideIconSvg(name, "#112233", 256)).toContain('stroke="#ffffff"');
    expect(lucideIconSvg(name, "#112233", 256)).toContain('width="256"');
  }
});

test("dry-run builds the complete plan, writes nothing, and reports counts and unmapped fields", () => {
  const fixture = makeFixture({
    "health-alex": true,
    "health-sam": true,
    "jobs-alex": true,
    "study-robin": true,
    "mail-sam": false,
  });
  try {
    const config = readHostConfig(fixture.configFile);
    const outcome = runMigration({
      snapshot: fixture.snapshot,
      source: join(fixture.root, "source"),
      root: fixture.targetRoot,
      config,
      dryRun: true,
    });
    expect(outcome.dryRun).toBe(true);
    expect(outcome.changed).toEqual([]);
    expect(existsSync(fixture.targetRoot)).toBe(false);
    expect(outcome.plan.agents).toHaveLength(7);
    const al = outcome.plan.agents.find((agent) => agent.slug === "health-alex")!;
    expect(al.stats.files).toBe(8);
    expect(al.stats.memoryFiles).toBe(1);
    expect(al.stats.memoryEntries).toBe(2);
    expect(al.stats.bytes).toBeGreaterThan(0);
    const hs = outcome.plan.agents.find((agent) => agent.slug === "health-sam")!;
    expect(hs.stats.memoryFiles).toBe(2);
    expect(hs.stats.memoryEntries).toBe(3);
    const text = formatPlan(outcome.plan, outcome);
    expect(text).toContain("dry run");
    expect(text).toContain("health-alex");
    expect(text).toContain("memoryEntries=2");
    expect(text).toContain("compact_window=650000");
    expect(text).toContain("max_subagents=1");
    // Carried over as google.person, so no longer listed as unmapped.
    expect(text).not.toContain("google_confirms_by");
    expect(text).toContain("missed_policy=run-once");
    // The instance has no Azure chat provider: the report names the model the agent moved to.
    expect(text).toContain(
      "model azure:gpt-6.2-sol has no provider on the new instance; it runs claude-agent/claude-sonnet-5-5#high",
    );
    for (const agent of outcome.plan.agents)
      expect(CHAT_PROVIDERS).toContain(agent.model.split("/")[0]);
    expect(text).not.toContain("alex@example.test");
    expect(outcome.plan.people.data.people.map((person) => person.id)).toEqual([
      "alex",
      "sam",
      "robin",
      "e2e",
    ]);
  } finally {
    pruneFixture(fixture.root);
  }
});

test("a real run writes agents, entries, sharing, people, icons and automations, then a rerun changes nothing", () => {
  const fixture = makeFixture({
    "health-alex": true,
    "health-sam": true,
    "jobs-alex": true,
    "study-robin": true,
    "mail-sam": false,
  });
  try {
    const sourceRoot = join(fixture.root, "source");
    const sourceBefore = snapshotTree(sourceRoot);
    const config = readHostConfig(fixture.configFile);
    const first = runMigration({
      snapshot: fixture.snapshot,
      source: sourceRoot,
      root: fixture.targetRoot,
      config,
    });
    expect(first.dryRun).toBe(false);
    expect(snapshotTree(sourceRoot)).toEqual(sourceBefore);

    const root = first.plan.root;
    expect(readdirSync(join(root, "agents")).sort()).toEqual([...FIXTURE_SLUGS].sort());
    interface FixtureEntry {
      id: string;
      name: string;
      model: string;
      instructions: string;
      permissions: Array<{ action: string; resource: string; effect: string }>;
      browser: boolean;
      google: { gmail: boolean; calendar: boolean; person?: string };
      messageAgents: string[];
    }
    const entries = JSON.parse(
      readFileSync(join(root, "opencode", "config", "opencode", "trustme-agents.json"), "utf8"),
    ) as { agents: Record<string, FixtureEntry> };
    expect(Object.keys(entries.agents)).toHaveLength(7);
    const dirOf = (slug: string) => join(root, "agents", slug);
    for (const slug of FIXTURE_SLUGS) {
      const entry = entries.agents[dirOf(slug)];
      expect(entry.id).toBe(slug);
      expect(entry.name).toBe(first.plan.agents.find((agent) => agent.slug === slug)!.name);
      const oldDir = join(sourceRoot, "agents", slug);
      expect(entry.instructions).toBe(readFileSync(join(oldDir, "AGENTS.md"), "utf8"));
      const targetFiles = snapshotTree(dirOf(slug));
      const sourceFiles = snapshotTree(oldDir);
      for (const [rel, state] of Object.entries(sourceFiles))
        expect(targetFiles[rel]?.hash, `${slug}/${rel}`).toBe(state.hash);
      expect(Object.keys(targetFiles).length).toBe(Object.keys(sourceFiles).length + 1);
      expect(JSON.parse(readFileSync(join(dirOf(slug), "opencode.json"), "utf8"))).toEqual({
        default_agent: slug,
      });
    }
    const healthAlex = entries.agents[dirOf("health-alex")];
    expect(healthAlex.model).toBe("claude-agent/claude-opus-5-5#high");
    expect(healthAlex.browser).toBe(true);
    expect(healthAlex.google).toEqual({ gmail: false, calendar: false });
    expect(healthAlex.messageAgents).toEqual([]);
    expect(rule(healthAlex.permissions, "*")).toBe("allow");
    expect(rule(healthAlex.permissions, "shell")).toBe("allow");
    expect(rule(healthAlex.permissions, "external_directory")).toBe("ask");
    for (const action of ["edit", "write"])
      expect(rule(healthAlex.permissions, action, "AGENTS.md")).toBe("deny");
    expect(rule(healthAlex.permissions, "browser_act")).toBe("allow");
    expect(rule(healthAlex.permissions, "webfetch")).toBe("allow");
    expect(rule(healthAlex.permissions, "websearch")).toBe("allow");
    expect(rule(healthAlex.permissions, "execute")).toBe("allow");
    expect(rule(healthAlex.permissions, "generate_image")).toBe("deny");
    expect(rule(healthAlex.permissions, "message_agent")).toBe("deny");
    expect(rule(healthAlex.permissions, "external_directory")).toBe("ask");
    for (const resource of ["AGENTS.md", "CLAUDE.md", ".claude/**", "opencode.json*"])
      for (const action of ["edit", "write"])
        expect(rule(healthAlex.permissions, action, resource)).toBe("deny");
    const healthSam = entries.agents[dirOf("health-sam")];
    expect(healthSam.model).toBe("google/gemini-4-neon");
    expect(rule(healthSam.permissions, "shell")).toBe("deny");
    expect(rule(healthSam.permissions, "browser_act")).toBe("deny");
    expect(rule(healthSam.permissions, "execute")).toBe("deny");
    expect(rule(healthSam.permissions, "generate_image")).toBe("allow");
    const jobs = entries.agents[dirOf("jobs-alex")];
    expect(jobs.model).toBe("claude-agent/claude-opus-5-5#xhigh");
    expect(jobs.messageAgents).toEqual([dirOf("mail-sam")]);
    expect(rule(jobs.permissions, "message_agent")).toBe("allow");
    expect(rule(jobs.permissions, "gmail_search_threads")).toBe("allow");
    expect(rule(jobs.permissions, "gmail_send_message")).toBe("ask");
    expect(rule(jobs.permissions, "gmail_send_draft")).toBe("ask");
    expect(rule(jobs.permissions, "calendar_list_events")).toBe("deny");
    expect(jobs.google).toEqual({ gmail: true, calendar: false, person: "alex" });
    const mail = entries.agents[dirOf("mail-sam")];
    expect(mail.messageAgents).toEqual([dirOf("jobs-alex")]);
    expect(mail.google).toEqual({ gmail: true, calendar: true, person: "alex" });
    expect(rule(mail.permissions, "calendar_create_event")).toBe("ask");
    expect(rule(mail.permissions, "calendar_list_events")).toBe("allow");
    const testBot = entries.agents[dirOf("test-bot")];
    expect(testBot.model).toBe("claude-agent/claude-sonnet-5-5#high");
    // Every agent runs on one of the instance's two chat providers.
    for (const entry of Object.values(entries.agents) as { model: string }[])
      expect(CHAT_PROVIDERS).toContain(entry.model.split("/")[0]);
    expect(testBot.browser).toBe(false);
    expect(rule(testBot.permissions, "execute")).toBe("deny");
    const study = entries.agents[dirOf("study-robin")];
    expect(study.model).toBe("claude-agent/claude-opus-5-5#high");
    const image = entries.agents[dirOf("image-robin")];
    expect(image.model).toBe("claude-agent/claude-sonnet-5-5#high");
    expect(rule(image.permissions, "generate_image")).toBe("allow");
    expect(rule(image.permissions, "gmail_send_message")).toBe("ask");

    // Each agent is its creator's (its first old owner); a private one stays shared with its other old owners, any
    // other starts shared with no one.
    const agentsJson = JSON.parse(readFileSync(join(root, "daemon", "agents.json"), "utf8")) as {
      agents: Record<string, { owner: string; sharedWith: string[] }>;
    };
    expect(agentsJson.agents[dirOf("health-alex")]).toEqual({ owner: "alex", sharedWith: [] });
    expect(agentsJson.agents[dirOf("health-sam")]).toEqual({
      owner: "sam",
      sharedWith: ["alex"],
    });
    expect(agentsJson.agents[dirOf("jobs-alex")]).toEqual({ owner: "alex", sharedWith: [] });
    expect(agentsJson.agents[dirOf("mail-sam")]).toEqual({ owner: "alex", sharedWith: [] });
    expect(agentsJson.agents[dirOf("test-bot")]).toEqual({ owner: "e2e", sharedWith: [] });
    expect(agentsJson.agents[dirOf("study-robin")]).toEqual({ owner: "robin", sharedWith: [] });
    expect(agentsJson.agents[dirOf("image-robin")]).toEqual({ owner: "alex", sharedWith: [] });
    for (const entry of Object.values(agentsJson.agents))
      expect("mainSessionId" in entry).toBe(false);

    const people = JSON.parse(readFileSync(join(root, "daemon", "people.json"), "utf8"));
    expect(people).toEqual({
      access: { team: "fixture.cloudflareaccess.com", aud: ["aud-fixture"] },
      local: "alex",
      people: [
        {
          id: "alex",
          name: "Alex",
          email: "alex@example.test",
          avatar: "avatars/alex.jpg",
        },
        { id: "sam", name: "Sam", email: "sam@example.test", avatar: "avatars/sam.png" },
        { id: "robin", name: "Robin", email: "robin@example.test" },
        { id: "e2e", name: "Test (fixture)", serviceTokens: ["svc-fixture.access"] },
      ],
    });
    expect(readFileSync(join(root, "daemon", "avatars", "alex.jpg"))).toEqual(
      readFileSync(join(sourceRoot, "avatars", "alex.jpg")),
    );
    expect(readFileSync(join(root, "daemon", "avatars", "sam.png"))).toEqual(
      readFileSync(join(sourceRoot, "avatars", "sam.png")),
    );
    expect(existsSync(join(root, "daemon", "avatars", "robin.jpg"))).toBe(false);
    expect(
      JSON.parse(readFileSync(join(root, "daemon", "people-instructions.json"), "utf8")),
    ).toEqual({
      instructions: { robin: { revision: 2, body: "Latest instruction for Robin." } },
    });

    const manifest = JSON.parse(readFileSync(join(root, "migrate", "manifest.json"), "utf8"));
    expect(manifest.version).toBe(1);
    expect(manifest.agents).toHaveLength(7);
    for (const agent of manifest.agents) {
      const png = readFileSync(join(root, "migrate", agent.png));
      expect(png.subarray(0, 8)).toEqual(
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      );
      expect(png.readUInt32BE(16)).toBe(256);
      expect(png.readUInt32BE(20)).toBe(256);
      expect(agent.directory).toBe(dirOf(agent.slug));
      expect(agent.name).toBe(first.plan.agents.find((item) => item.slug === agent.slug)!.name);
      expect(agent.color).toMatch(/^#[0-9a-f]{6}$/);
      expect(hasLucideIcon(agent.icon)).toBe(true);
    }
    expect(manifest.automations).toEqual([
      {
        agent: "mail-sam",
        directory: dirOf("mail-sam"),
        name: "Mail pass daily at 09:00",
        prompt: "Do the daily mail pass.",
        trigger: { type: "cron", cron: "0 9 * * *", tz: "Europe/Istanbul" },
        paused: true,
        unmapped: [
          "missed_policy=run-once",
          "limit_policy=wait",
          "run_in=main",
          "created_by=agent",
        ],
      },
    ]);
    for (const file of [
      "daemon/agents.json",
      "daemon/people.json",
      "opencode/config/opencode/trustme-agents.json",
    ]) {
      expect(statSync(join(root, file)).mode & 0o777).toBe(0o600);
    }

    const afterFirst = snapshotTree(root);
    const second = runMigration({ snapshot: fixture.snapshot, source: sourceRoot, root, config });
    expect(second.changed).toEqual([]);
    expect(second.copied).toEqual([]);
    expect(second.kept).toEqual([]);
    expect(snapshotTree(root)).toEqual(afterFirst);

    const dryAfter = runMigration({
      snapshot: fixture.snapshot,
      source: sourceRoot,
      root,
      config,
      dryRun: true,
    });
    expect(dryAfter.changed).toEqual([]);
    expect(snapshotTree(root)).toEqual(afterFirst);
  } finally {
    pruneFixture(fixture.root);
  }
});

test("privacy is one config line: toggling mail-sam changes only its private flag", () => {
  const fixture = makeFixture({
    "health-alex": true,
    "health-sam": true,
    "jobs-alex": true,
    "study-robin": true,
    "mail-sam": false,
  });
  try {
    const source = join(fixture.root, "source");
    const base = buildPlan({
      snapshot: fixture.snapshot,
      source,
      root: fixture.targetRoot,
      config: readHostConfig(fixture.configFile),
    });
    expect(base.agents.find((agent) => agent.slug === "mail-sam")!.private).toBe(false);
    const toggledFile = join(fixture.root, "toggled.json");
    write(
      toggledFile,
      JSON.stringify({
        private: {
          "health-alex": true,
          "health-sam": true,
          "jobs-alex": true,
          "study-robin": true,
          "mail-sam": true,
        },
      }),
    );
    const toggled = buildPlan({
      snapshot: fixture.snapshot,
      source,
      root: fixture.targetRoot,
      config: readHostConfig(toggledFile),
    });
    const before = base.agents.map(({ slug, private: isPrivate, owner, sharedWith }) => ({
      slug,
      private: isPrivate,
      owner,
      sharedWith,
    }));
    const after = toggled.agents.map(({ slug, private: isPrivate, owner, sharedWith }) => ({
      slug,
      private: isPrivate,
      owner,
      sharedWith,
    }));
    const others = (rows: typeof before) => rows.filter((item) => item.slug !== "mail-sam");
    expect(others(after)).toEqual(others(before));
    expect(after.find((item) => item.slug === "mail-sam")).toEqual({
      ...before.find((item) => item.slug === "mail-sam")!,
      private: true,
    });
    expect(() => readHostConfig(join(fixture.root, "missing.json"))).toThrow(/not found/);
  } finally {
    pruneFixture(fixture.root);
  }
});

test("a private agent keeps its other old owners; the config can give an agent another owner", () => {
  const fixture = makeFixture({ "health-sam": true, "image-robin": true });
  try {
    const source = join(fixture.root, "source");
    const configFile = join(fixture.root, "owners.json");
    write(
      configFile,
      JSON.stringify({ private: { "image-robin": true }, owners: { "test-bot": "alex" } }),
    );
    const plan = buildPlan({
      snapshot: fixture.snapshot,
      source,
      root: fixture.targetRoot,
      config: readHostConfig(configFile),
    });
    const of = (slug: string) => {
      const agent = plan.agents.find((candidate) => candidate.slug === slug)!;
      return { owner: agent.owner, sharedWith: agent.sharedWith };
    };
    expect(of("image-robin")).toEqual({ owner: "alex", sharedWith: ["sam"] });
    expect(of("test-bot")).toEqual({ owner: "alex", sharedWith: [] });
    write(configFile, JSON.stringify({ owners: { "test-bot": "nobody" } }));
    expect(() =>
      buildPlan({
        snapshot: fixture.snapshot,
        source,
        root: fixture.targetRoot,
        config: readHostConfig(configFile),
      }),
    ).toThrow(/not one of the people/);
    write(configFile, JSON.stringify({ owners: { "test-bot": 1 } }));
    expect(() => readHostConfig(configFile)).toThrow(/must be a person id/);
  } finally {
    pruneFixture(fixture.root);
  }
});

test("existing modified target files are kept untouched on rerun, and unsupported schedules are reported", () => {
  const fixture = makeFixture({});
  try {
    const source = join(fixture.root, "source");
    const config = readHostConfig(fixture.configFile);
    const first = runMigration({
      snapshot: fixture.snapshot,
      source,
      root: fixture.targetRoot,
      config,
    });
    const root = first.plan.root;
    const targetNote = join(root, "agents", "health-alex", "files", "uploads", "note.txt");
    writeFileSync(targetNote, "agent edited this\n");
    chmodSync(targetNote, 0o600);
    const before = snapshotTree(root);
    const second = runMigration({ snapshot: fixture.snapshot, source, root, config });
    expect(second.changed).toEqual([]);
    expect(second.copied).toEqual([]);
    expect(second.kept).toContain("agents/health-alex/files/uploads/note.txt");
    const after = snapshotTree(root);
    expect(after["agents/health-alex/files/uploads/note.txt"]).toEqual(
      before["agents/health-alex/files/uploads/note.txt"],
    );
    expect(readFileSync(targetNote, "utf8")).toBe("agent edited this\n");
    const schedule = {
      id: "s2",
      agent_id: "a1",
      name: "Every hour",
      prompt: "p",
      spec_json: JSON.stringify({ type: "every", everyMs: 3600000 }),
      timezone: "UTC",
      active: 1,
      missed_policy: "skip",
      limit_policy: "skip",
      run_in: "main",
      created_by: "user",
      temporary: 0,
      expires_at: null,
      acting_user_id: null,
      source_thread_id: null,
      revision: 1,
      agent_constrained: 0,
      interval_anchor_at: 0,
    };
    expect(createScheduleAutomation(schedule, "health-alex", root)).toEqual({
      skipped: 'schedule s2 trigger type "every" not mapped',
    });
  } finally {
    pruneFixture(fixture.root);
  }
});

test("the migrator refuses the live database under the source folder as a snapshot", () => {
  const fixture = makeFixture({});
  try {
    const source = join(fixture.root, "source");
    const liveCopy = join(source, "state.sqlite");
    write(liveCopy, readFileSync(fixture.snapshot));
    const config = readHostConfig(fixture.configFile);
    expect(() =>
      runMigration({ snapshot: liveCopy, source, root: fixture.targetRoot, config, dryRun: true }),
    ).toThrow(/live trustme database/);
    expect(existsSync(fixture.targetRoot)).toBe(false);
  } finally {
    pruneFixture(fixture.root);
  }
});

test("the icon renderer makes a deterministic 256x256 PNG on macOS", () => {
  if (process.platform !== "darwin") return;
  const first = renderLucideIconPng("heart-pulse", "#38bdf8");
  const second = renderLucideIconPng("heart-pulse", "#38bdf8");
  expect(first.equals(second)).toBe(true);
  expect(first.length).toBeLessThan(512 * 1024);
  expect(first.readUInt32BE(16)).toBe(256);
  expect(first.readUInt32BE(20)).toBe(256);
  expect(lucideIconSvg("heart-pulse", "#38bdf8")).toContain('fill="#38bdf8"');
});
