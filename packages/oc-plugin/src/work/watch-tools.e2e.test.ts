import { afterEach, expect, test } from "bun:test";
import { object } from "../delegation/values.js";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { JsonValue } from "@opencode/client";
import { requests } from "../../test-utils/fixtures";
import { startOpenCode, type OpenCodeService } from "../../test-utils/opencode";
import { removeSessions, sharedPool } from "../../test-utils/shared-fixture";
import { startFakeModel, type ModelTurn } from "../../test-utils/opencode-model";
import { installFakeGh, type FakeGhReply } from "./fake-gh.js";
import { readWork, type WorkRecord } from "./shared.js";
import { workMetadata } from "./writer.js";
import { graphql, LOGGED_IN, output, refusal } from "./tool-fixtures.js";

type HistoryItem = Awaited<ReturnType<OpenCodeService["client"]["session"]["context"]>>[number];
type AssistantTool = Extract<
  Extract<HistoryItem, { type: "assistant" }>["content"][number],
  { type: "tool" }
>;

const PLUGIN_SOURCE = `import nativePlugin, { setup } from ${JSON.stringify(
  resolve(import.meta.dir, "../index.ts"),
)};
import { watchIndex } from ${JSON.stringify(resolve(import.meta.dir, "./watch-index.ts"))};
export default { ...nativePlugin, async setup(ctx) {
  let failIndex = false;
  const base = ctx.storage;
  const storage = {
    ...base,
    async set(key, value) {
      if (failIndex && String(key).startsWith("work/watch/v1/")) throw new Error("scripted watch index failure");
      return base.set(key, value);
    },
    async remove(key) {
      if (failIndex && String(key).startsWith("work/watch/v1/")) throw new Error("scripted watch index failure");
      return base.remove(key);
    },
  };
  return setup({ ...ctx, storage }, { rpc: [{
    methods: {
      "test.watch_index.list": { input: { type: "object", additionalProperties: true }, output: {} },
      "test.watch_index.clear": { input: { type: "object", additionalProperties: true }, output: {} },
      "test.watch_index.fail": { input: { type: "object", additionalProperties: true }, output: {} },
      "test.watch_index.seed": { input: { type: "object", additionalProperties: true }, output: {} },
    },
    handlers: {
      async "test.watch_index.list"() { return { entries: await watchIndex({ storage }).list() }; },
      async "test.watch_index.clear"() {
        failIndex = false;
        const index = watchIndex({ storage });
        for (const { sessionID, ref } of await index.list()) await index.remove(sessionID, ref);
        return {};
      },
      async "test.watch_index.fail"({ fail }) { failIndex = Boolean(fail); return {}; },
      async "test.watch_index.seed"({ sessionID, own }) {
        const index = watchIndex({ storage });
        for (let number = 1; number <= 90; number++)
          await index.set({ sessionID: "ses_seed_" + Math.floor((number - 1) / 10), ref: "acme/seed#" + number, kind: "pr", events: ["checks"], since: 1 });
        for (let number = 91; number <= 100; number++)
          await index.set(own
            ? { sessionID, ref: "Acme/Widget#" + number, kind: "pr", events: ["checks"], since: 10 }
            : { sessionID: "ses_seed_late_" + number, ref: "acme/seed#" + number, kind: "pr", events: ["checks"], since: 1 });
        return {};
      },
    },
  }] });
}};
`;

function script(...calls: { name: string; args: Record<string, unknown> }[]): ModelTurn[] {
  return calls.flatMap((call) => [{ toolCalls: [call] }, { text: "Done" }]);
}

interface Case {
  turns: ModelTurn[];
  gh: Record<string, FakeGhReply>;
}

/** One service for the file's cases: each scripts its own model turns and `gh`, in its own folder. */
async function startShared() {
  const root = await mkdtemp(join(tmpdir(), "work-watch-e2e-"));
  await Bun.write(join(root, "server.mjs"), PLUGIN_SOURCE);
  const bin = join(root, "bin");
  const turns: ModelTurn[] = [];
  const model = startFakeModel({ turns });
  const service = await startOpenCode({
    config: {
      ...model.config,
      permissions: [{ action: "*", resource: "*", effect: "allow" }],
    },
    plugins: [root],
    plain: { env: { PATH: installFakeGh(bin, {}).env.PATH } },
  });
  let cases = 0;
  return {
    service,
    api: requests(service),
    async script({ turns: next, gh }: Case) {
      model.reset();
      turns.splice(0, turns.length, ...next);
      installFakeGh(bin, gh);
      const directory = join(service.root, `project-${++cases}`);
      await mkdir(directory);
      return directory;
    },
    async close() {
      try {
        await service.stop();
      } finally {
        await model.stop();
        await rm(root, { recursive: true, force: true });
      }
    },
  };
}

const shared = sharedPool<Awaited<ReturnType<typeof startShared>>, never>({
  start: startShared,
  close: (fixture) => fixture.close(),
  // The watch index is the host's own, so a case must not find the last one's entries.
  async reset({ api, service }) {
    await api.rpc(service.directory, "test.watch_index.clear", {});
  },
  quiesce: (fixture) => removeSessions(fixture.service.client),
});
const handedOut: Awaited<ReturnType<typeof startShared>>[] = [];

afterEach(async () => {
  for (const fixture of handedOut.splice(0)) await shared.release(fixture);
});

async function start(options: Case) {
  const fixture = await shared();
  handedOut.push(fixture);
  const directory = await fixture.script(options);
  const service: OpenCodeService = { ...fixture.service, directory };
  const { api } = fixture;
  const session = await service.client.session.create({ location: { directory } });
  const sessionID = session.id;
  return {
    service,
    api,
    sessionID,
    stored: async () => readWork(await service.client.session.get({ sessionID })),
    entries: async () => {
      const reply = object(await api.rpc(directory, "test.watch_index.list", {}));
      if (!Array.isArray(reply.entries)) throw new Error("Missing watch entries");
      return reply.entries.map(object);
    },
  };
}

async function runTool(
  service: OpenCodeService,
  sessionID: string,
  name: string,
): Promise<AssistantTool["state"]> {
  const before = new Set(
    (await service.client.session.context({ sessionID })).map((message) => message.id),
  );
  await service.client.session.prompt({ sessionID, text: `Run ${name}` });
  await service.client.experimental.session.wait({ sessionID });
  const history = await service.client.session.context({ sessionID });
  let part: AssistantTool | undefined;
  for (const message of history) {
    if (message.type !== "assistant" || before.has(message.id)) continue;
    for (const item of message.content) if (item.type === "tool" && item.name === name) part = item;
  }
  if (!part) throw new Error(`Missing recorded tool call ${name}: ${JSON.stringify(history)}`);
  return part.state;
}

function metadata(record: WorkRecord): Record<string, JsonValue> {
  return workMetadata({}, record);
}

/** The `edit_work_items` call a scripted turn makes. */
const edit = (args: { add?: unknown[]; remove?: string[] }) => ({ name: "edit_work_items", args });

const TOOL = "edit_work_items";

test("edit_work_items with watch stores it in the record and the index; [] clears both, and remove removes the entry", async () => {
  const harness = await start({
    gh: { ...LOGGED_IN, ...graphql({ title: "Add the card" }) },
    turns: script(
      edit({ add: [{ ref: "Acme/Widget#12", watch: ["review", "checks"] }] }),
      edit({ add: ["Acme/Widget#12"] }),
      edit({ add: [{ ref: "Acme/Widget#13", watch: ["comment", "close"] }] }),
      edit({ add: [{ ref: "Acme/Widget#12", watch: [] }] }),
      edit({ add: [{ ref: "Acme/Widget#12", watch: ["merge"] }] }),
      edit({ remove: ["Acme/Widget#12"] }),
      edit({ remove: ["Acme/Widget#13"] }),
      edit({ add: [{ ref: "Acme/Widget#20", watch: ["checks"] }] }),
      edit({ add: [{ ref: "Acme/Widget#20", watch: ["checks"] }] }),
      edit({ remove: ["Acme/Widget#20"] }),
    ),
  });
  const { service, api, sessionID, stored, entries } = harness;
  const item = (number: number, watch?: string[]) => ({
    ref: `Acme/Widget#${number}`,
    kind: "pr",
    title: "Add the card",
    url: "https://github.com/Acme/Widget/pull/12",
    ...(watch ? { watch } : {}),
  });

  // 1. A watched link stores the ordered, de-duplicated set and an index entry.
  const linked = output(await runTool(service, sessionID, TOOL));
  expect(linked).toEqual({
    added: [item(12, ["checks", "review"])],
    updated: [],
    removed: [],
    refused: [],
  });
  expect((await stored())?.links[0]?.watch).toEqual(["checks", "review"]);
  const first = await entries();
  expect(first).toEqual([
    {
      sessionID,
      ref: "Acme/Widget#12",
      kind: "pr",
      events: ["checks", "review"],
      since: expect.any(Number),
    },
  ]);

  // 2. Adding it again without watch updates it and keeps the existing watch and its index entry.
  const relinked = output(await runTool(service, sessionID, TOOL));
  expect(relinked).toMatchObject({ added: [], updated: [item(12, ["checks", "review"])] });
  expect((await stored())?.links[0]?.watch).toEqual(["checks", "review"]);
  expect(await entries()).toEqual(first);

  // 3. A second watched link gets a second entry.
  const second = output(await runTool(service, sessionID, TOOL));
  expect(second).toMatchObject({ added: [item(13, ["comment", "close"])] });
  expect((await entries()).map((entry) => entry.ref)).toEqual(["Acme/Widget#12", "Acme/Widget#13"]);

  // 4. watch [] clears the record's watch and removes the index entry.
  const cleared = output(await runTool(service, sessionID, TOOL));
  expect(cleared).toMatchObject({ updated: [item(12)], refused: [] });
  expect((await stored())?.links.find((link) => link.ref === "Acme/Widget#12")?.watch).toBe(
    undefined,
  );
  expect((await entries()).map((entry) => entry.ref)).toEqual(["Acme/Widget#13"]);

  // 5. Watching again creates the entry; removing removes it.
  expect(output(await runTool(service, sessionID, TOOL))).toMatchObject({
    updated: [item(12, ["merge"])],
  });
  expect((await entries()).map((entry) => entry.ref)).toEqual(["Acme/Widget#12", "Acme/Widget#13"]);
  expect(output(await runTool(service, sessionID, TOOL))).toMatchObject({
    removed: ["Acme/Widget#12"],
  });
  expect((await entries()).map((entry) => entry.ref)).toEqual(["Acme/Widget#13"]);
  expect(output(await runTool(service, sessionID, TOOL))).toMatchObject({
    removed: ["Acme/Widget#13"],
  });
  expect(await entries()).toEqual([]);

  // 6. A failing index set fails the tool and writes nothing; the retry succeeds.
  await api.rpc(service.directory, "test.watch_index.fail", { fail: true });
  const failed = await runTool(service, sessionID, TOOL);
  expect(failed.status).toBe("error");
  expect(JSON.stringify(failed)).toContain("scripted watch index failure");
  expect(await stored()).toMatchObject({ links: [] });
  expect(await entries()).toEqual([]);
  await api.rpc(service.directory, "test.watch_index.fail", { fail: false });
  const retried = output(await runTool(service, sessionID, TOOL));
  expect(retried).toMatchObject({ added: [item(20, ["checks"])] });
  expect((await stored())?.links.find((link) => link.ref === "Acme/Widget#20")?.watch).toEqual([
    "checks",
  ]);
  expect((await entries()).map((entry) => entry.ref)).toEqual(["Acme/Widget#20"]);
  expect(output(await runTool(service, sessionID, TOOL))).toMatchObject({
    removed: ["Acme/Widget#20"],
  });
  expect(await stored()).toMatchObject({ links: [] });
  expect(await entries()).toEqual([]);
}, 90_000);

test("edit_work_items on an issue refuses checks with a plain reason, and takes comment and close", async () => {
  const harness = await start({
    gh: { ...LOGGED_IN, ...graphql({ title: "Better Auth reads", typename: "Issue" }) },
    turns: script(
      edit({ add: [{ ref: "Acme/Widget#7", watch: ["checks"] }] }),
      edit({ add: [{ ref: "Acme/Widget#7", watch: ["comment", "close"] }] }),
    ),
  });
  const { service, sessionID, stored, entries } = harness;

  const refused = output(await runTool(service, sessionID, TOOL));
  expect(refused).toEqual({
    added: [],
    updated: [],
    removed: [],
    refused: [{ ref: "Acme/Widget#7", reason: "An issue can only watch comment and close" }],
  });
  expect(await stored()).toBeNull();
  expect(await entries()).toEqual([]);

  const linked = output(await runTool(service, sessionID, TOOL));
  expect(linked).toMatchObject({
    added: [{ ref: "Acme/Widget#7", kind: "issue", watch: ["comment", "close"] }],
    refused: [],
  });
  expect((await stored())?.links[0]).toMatchObject({
    ref: "Acme/Widget#7",
    kind: "issue",
    watch: ["comment", "close"],
  });
  expect(await entries()).toEqual([
    {
      sessionID,
      ref: "Acme/Widget#7",
      kind: "issue",
      events: ["comment", "close"],
      since: expect.any(Number),
    },
  ]);
}, 60_000);

test("a new watch past the per-session limit is refused with a plain reason, and the rest of the call goes through", async () => {
  const harness = await start({
    gh: { ...LOGGED_IN, ...graphql({ title: "Add the card" }) },
    turns: script(
      edit({ add: [{ ref: "Acme/Widget#99", watch: ["checks"] }, "Acme/Widget#98"] }),
      edit({ add: ["Acme/Widget#99"] }),
    ),
  });
  const { service, sessionID, stored, entries } = harness;
  const links = Array.from({ length: 10 }, (_, index) => ({
    ref: `Acme/Widget#${index + 1}`,
    kind: "pr" as const,
    title: `Watched ${index + 1}`,
    added: 1_700_000_000_000 + index,
    watch: ["checks" as const],
  }));
  await service.client.session.update({
    sessionID,
    metadata: metadata({ v: 1, sessionID, rev: 1, links, needs: [] }),
  });

  const reply = output(await runTool(service, sessionID, TOOL));
  expect(reply).toMatchObject({
    added: [{ ref: "Acme/Widget#98" }],
    refused: [{ ref: "Acme/Widget#99", reason: "A session can watch at most 10 items" }],
  });
  const unchanged = await stored();
  expect(unchanged?.links).toHaveLength(11);
  expect(unchanged?.links.some((link) => link.ref === "Acme/Widget#99")).toBe(false);
  expect(await entries()).toEqual([]);

  // An unwatched link past the limit is allowed.
  const unwatched = output(await runTool(service, sessionID, TOOL));
  expect(unwatched).toMatchObject({ added: [{ ref: "Acme/Widget#99" }], refused: [] });
  expect(unwatched.added).not.toContainEqual(expect.objectContaining({ watch: expect.anything() }));
  const record = await stored();
  expect(record?.links).toHaveLength(12);
  expect(record?.links.at(-1)?.ref).toBe("Acme/Widget#99");
  expect(record?.links.at(-1)?.watch).toBeUndefined();
}, 60_000);

test("a new watch past the host total fails the call with work_limit and writes nothing", async () => {
  const harness = await start({
    gh: { ...LOGGED_IN, ...graphql({ title: "Add the card" }) },
    turns: script(
      edit({ add: [{ ref: "Acme/Widget#99", watch: ["checks"] }] }),
      edit({ add: ["Acme/Widget#98"] }),
    ),
  });
  const { service, api, sessionID, stored, entries } = harness;
  await api.rpc(service.directory, "test.watch_index.seed", { sessionID, own: false });
  expect(await entries()).toHaveLength(100);

  refusal(await runTool(service, sessionID, TOOL), "At most 100 items can be watched on this host");
  expect(await stored()).toBeNull();
  expect(await entries()).toHaveLength(100);
  expect((await entries()).some((entry) => entry.sessionID === sessionID)).toBe(false);

  // Without a watch the link is written and the index stays untouched.
  const unwatched = output(await runTool(service, sessionID, TOOL));
  expect(unwatched).toMatchObject({ added: [{ ref: "Acme/Widget#98" }] });
  expect((await stored())?.links.map((link) => link.ref)).toEqual(["Acme/Widget#98"]);
  expect(await entries()).toHaveLength(100);
  expect((await entries()).some((entry) => entry.sessionID === sessionID)).toBe(false);
}, 60_000);

test("updating a ref that already has an index entry still works when the host total is full", async () => {
  const harness = await start({
    gh: { ...LOGGED_IN, ...graphql({ title: "Add the card" }) },
    turns: script(edit({ add: [{ ref: "Acme/Widget#91", watch: ["review"] }] })),
  });
  const { service, api, sessionID, stored, entries } = harness;
  await api.rpc(service.directory, "test.watch_index.seed", { sessionID, own: true });
  const links = Array.from({ length: 10 }, (_, index) => ({
    ref: `Acme/Widget#${91 + index}`,
    kind: "pr" as const,
    title: `Watched ${91 + index}`,
    added: 1_700_000_000_000 + index,
    watch: ["checks" as const],
  }));
  await service.client.session.update({
    sessionID,
    metadata: metadata({ v: 1, sessionID, rev: 1, links, needs: [] }),
  });
  expect(await entries()).toHaveLength(100);

  const relinked = output(await runTool(service, sessionID, TOOL));
  expect(relinked).toMatchObject({ updated: [{ ref: "Acme/Widget#91", watch: ["review"] }] });
  expect((await stored())?.links.find((link) => link.ref === "Acme/Widget#91")?.watch).toEqual([
    "review",
  ]);
  const after = await entries();
  expect(after).toHaveLength(100);
  expect(after.find((entry) => entry.ref === "Acme/Widget#91")?.events).toEqual(["review"]);
}, 60_000);
