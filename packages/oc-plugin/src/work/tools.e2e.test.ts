import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { OpenCodeClient, JsonValue } from "@opencode/client";
import { startService, type Fixture, type FixtureOptions } from "../delegation/fixture-service.js";
import { callTool, findScriptedCall, messageIDs } from "../delegation/fixture-tools.js";
import { installFakeGh, type FakeGhReply } from "./fake-gh.js";
import { runGit, githubRemote } from "./git.js";
import { readWork, WORK_KEY, type WorkRecord } from "./shared.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

const LOGGED_IN = { "auth status": { stdout: "Logged in to github.com\n" } } as const;

function graphql(reply: { title?: string; typename?: string; draft?: boolean } = {}) {
  return {
    "api graphql": {
      stdout: JSON.stringify({
        data: {
          repository: {
            nameWithOwner: "Acme/Widget",
            issueOrPullRequest: {
              __typename: reply.typename ?? "PullRequest",
              title: reply.title ?? "Add the card",
              url: "https://github.com/Acme/Widget/pull/12",
              state: "OPEN",
              isDraft: reply.draft ?? false,
              merged: false,
            },
          },
        },
      }),
    },
  };
}

async function fakeGh(script: Record<string, FakeGhReply>) {
  const dir = await mkdtemp(join(tmpdir(), "work-tools-gh-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return installFakeGh(dir, script);
}

async function setup(options: FixtureOptions = {}) {
  const service = await startService(options);
  cleanups.push(() => service.close());
  const session = await service.client.session.create({
    location: { directory: service.directory },
  });
  return { service, sessionID: session.id };
}

async function invoke(
  service: Fixture,
  sessionID: string,
  name: string,
  args: Record<string, unknown>,
) {
  return callTool(service.client, sessionID, name, args);
}

function output(state: Awaited<ReturnType<typeof callTool>>) {
  expect(state.status).toBe("completed");
  if (state.status !== "completed" || state.content[0]?.type !== "text")
    throw new Error("Missing result");
  return JSON.parse(state.content[0].text) as Record<string, unknown>;
}

function refusal(state: Awaited<ReturnType<typeof callTool>>, text: string) {
  expect(state.status).toBe("error");
  expect(JSON.stringify(state)).toContain(text);
}

async function stored(client: OpenCodeClient, sessionID: string): Promise<WorkRecord | null> {
  return readWork(await client.session.get({ sessionID }));
}

function metadata(record: WorkRecord): Record<string, JsonValue> {
  return { [WORK_KEY]: record as unknown as JsonValue };
}

function seedRecord(
  sessionID: string,
  links: WorkRecord["links"],
  needs: WorkRecord["needs"] = [],
) {
  return {
    v: 1,
    sessionID,
    rev: 1,
    links,
    needs,
  } satisfies WorkRecord;
}

test("needs_user stores the call's messageID, callID and agent, and needs_user_done resolves it", async () => {
  const { service, sessionID } = await setup();
  const before = await messageIDs(service.client, sessionID);
  const state = await invoke(service, sessionID, "needs_user", {
    title: "Pick the admin route slug",
    detail: "Use the admin slug in the router",
  });
  const result = output(state);
  expect(result.id).toMatch(/^need_[0-9a-f]+$/);
  const history = await service.client.session.context({ sessionID });
  const part = findScriptedCall(history, before, "needs_user", {
    title: "Pick the admin route slug",
    detail: "Use the admin slug in the router",
  });
  expect(part).toBeDefined();
  const message = history.find((entry) =>
    entry.type === "assistant"
      ? entry.content.some((item) => item.type === "tool" && item.id === part!.id)
      : false,
  );
  const record = await stored(service.client, sessionID);
  expect(record?.needs).toEqual([
    {
      id: result.id as string,
      title: "Pick the admin route slug",
      detail: "Use the admin slug in the router",
      messageID: message!.id,
      callID: part!.id,
      created: expect.any(Number),
      ...(record?.needs[0]?.agent ? { agent: record.needs[0].agent } : {}),
    },
  ]);
  expect(record?.needs[0]?.messageID).toBe(message!.id);
  expect(record?.needs[0]?.callID).toBe(part!.id);
  expect(record?.v).toBe(1);
  expect(record?.sessionID).toBe(sessionID);
  expect(record?.rev).toBe(1);

  const done = output(await invoke(service, sessionID, "needs_user_done", { id: result.id }));
  expect(done).toEqual({ resolved: true });
  expect((await stored(service.client, sessionID))?.needs).toEqual([]);
  // Unknown or already resolved ids are not errors.
  expect(output(await invoke(service, sessionID, "needs_user_done", { id: result.id }))).toEqual({
    resolved: false,
  });
  expect(output(await invoke(service, sessionID, "needs_user_done", { id: "need_nope" }))).toEqual({
    resolved: false,
  });
}, 60_000);

test("annotations.apply needs.resolve removes a need added by needs_user", async () => {
  const { service, sessionID } = await setup();
  const id = output(await invoke(service, sessionID, "needs_user", { title: "Approve the deploy" }))
    .id as string;
  const reply = await service.client.rpc.call({
    rpcID: "opencode-improved",
    method: "annotations.apply",
    input: { sessionID, ops: [{ op: "needs.resolve", id }] },
    location: { directory: service.directory },
  });
  expect(reply.output).toMatchObject({ work: { v: 1, sessionID, rev: 2, needs: [] } });
  expect((await stored(service.client, sessionID))?.needs).toEqual([]);
}, 60_000);

test("needs_user refuses an empty title and the 20 open need limit", async () => {
  const { service, sessionID } = await setup();
  refusal(await invoke(service, sessionID, "needs_user", { title: "   " }), "empty");
  const needs = Array.from({ length: 20 }, (_, index) => ({
    id: `need_${index}`,
    title: `Need ${index}`,
    messageID: "msg_x",
    callID: `call_${index}`,
    created: 1_700_000_000_000 + index,
  }));
  await service.client.session.update({
    sessionID,
    metadata: metadata(seedRecord(sessionID, [], needs)),
  });
  refusal(
    await invoke(service, sessionID, "needs_user", { title: "One too many" }),
    "at most 20 open needs",
  );
  expect((await stored(service.client, sessionID))?.needs).toHaveLength(20);
}, 60_000);

test("work_link resolves kind and title through gh, records provenance, and nests under a parent", async () => {
  const fake = await fakeGh({ ...LOGGED_IN, ...graphql({ title: "Add the card" }) });
  const { service, sessionID } = await setup({ env: { PATH: fake.env.PATH } });
  const before = await messageIDs(service.client, sessionID);
  const state = await invoke(service, sessionID, "work_link", {
    ref: "https://github.com/acme/widget/pull/12",
  });
  expect(output(state)).toEqual({
    ref: "Acme/Widget#12",
    kind: "pr",
    title: "Add the card",
    url: "https://github.com/Acme/Widget/pull/12",
  });
  const history = await service.client.session.context({ sessionID });
  const entry = findScriptedCall(history, before, "work_link", {
    ref: "https://github.com/acme/widget/pull/12",
  });
  const message = history.find((m) =>
    m.type === "assistant"
      ? m.content.some((item) => item.type === "tool" && item.id === entry!.id)
      : false,
  );
  const record = await stored(service.client, sessionID);
  expect(record?.links).toHaveLength(1);
  expect(record?.links[0]).toMatchObject({
    ref: "Acme/Widget#12",
    kind: "pr",
    title: "Add the card",
    messageID: message!.id,
    callID: entry!.id,
  });
  expect(record?.links[0]?.added).toBeGreaterThan(0);

  // Relinking the same ref is idempotent: one link, same provenance, and no write or rev bump.
  const snapshot = JSON.stringify((await service.client.session.get({ sessionID })).metadata);
  const again = output(await invoke(service, sessionID, "work_link", { ref: "Acme/Widget#12" }));
  expect(again).toMatchObject({ ref: "Acme/Widget#12", kind: "pr", title: "Add the card" });
  expect((await stored(service.client, sessionID))?.links).toHaveLength(1);
  expect((await stored(service.client, sessionID))?.rev).toBe(1);
  expect(JSON.stringify((await service.client.session.get({ sessionID })).metadata)).toBe(snapshot);
  expect((await stored(service.client, sessionID))?.links[0]).toMatchObject({
    messageID: message!.id,
    callID: entry!.id,
  });

  // An unknown parent is refused before any write.
  refusal(
    await invoke(service, sessionID, "work_link", {
      ref: "acme/widget#34",
      parent: "acme/other#1",
    }),
    "Link the parent first",
  );
  // A self parent is refused.
  refusal(
    await invoke(service, sessionID, "work_link", {
      ref: "acme/widget#12",
      parent: "acme/widget#12",
    }),
    "nested under itself",
  );
  expect(fake.calls().some((call) => call[0] === "api" && call[1] === "graphql")).toBe(true);
}, 60_000);

test("work_link with #123 uses the folder's GitHub remote, and refuses without one", async () => {
  const fake = await fakeGh({
    ...LOGGED_IN,
    ...graphql({ title: "Short ref issue", typename: "Issue" }),
  });
  const { service, sessionID } = await setup({ env: { PATH: fake.env.PATH } });
  const committed = await runGit(["init", "-q"], { cwd: service.directory });
  expect(committed.ok).toBe(true);
  const added = await runGit(["remote", "add", "origin", "git@github.com:acme/widget.git"], {
    cwd: service.directory,
  });
  expect(added.ok).toBe(true);
  expect(await githubRemote(service.directory)).toBe("acme/widget");
  const result = output(await invoke(service, sessionID, "work_link", { ref: "#12" }));
  expect(result).toEqual({
    ref: "Acme/Widget#12",
    kind: "issue",
    title: "Short ref issue",
    url: "https://github.com/Acme/Widget/pull/12",
  });
  await rm(join(service.directory, ".git"), { recursive: true, force: true });
  refusal(await invoke(service, sessionID, "work_link", { ref: "#13" }), "no GitHub remote");
}, 60_000);

test("work_link refuses with plain reasons: no gh, signed out, not found, junk and 50 links", async () => {
  // No gh at all: PATH is an empty directory.
  const empty = await mkdtemp(join(tmpdir(), "work-tools-empty-"));
  cleanups.push(() => rm(empty, { recursive: true, force: true }));
  const noGh = await setup({ env: { PATH: empty } });
  refusal(
    await invoke(noGh.service, noGh.sessionID, "work_link", { ref: "Acme/Widget#12" }),
    "gh isn't installed on this host",
  );
  expect(await stored(noGh.service.client, noGh.sessionID)).toBeNull();
  cleanups.push(async () => {
    await noGh.service.close();
  });

  const signedOut = await fakeGh({
    "auth status": {
      stderr: "You are not logged in to github.com. Run gh auth login\n",
      code: 1,
    },
  });
  const out = await setup({ env: { PATH: signedOut.env.PATH } });
  refusal(
    await invoke(out.service, out.sessionID, "work_link", { ref: "Acme/Widget#12" }),
    "gh isn't signed in on this host",
  );

  const notFound = await fakeGh({
    ...LOGGED_IN,
    "api graphql": {
      stdout: JSON.stringify({
        errors: [
          { message: "Could not resolve to an Issue or PullRequest with the number of 99." },
        ],
      }),
    },
  });
  const missing = await setup({ env: { PATH: notFound.env.PATH } });
  refusal(
    await invoke(missing.service, missing.sessionID, "work_link", { ref: "Acme/Widget#99" }),
    "was not found",
  );

  const ok = await fakeGh({ ...LOGGED_IN, ...graphql({ title: "Add the card" }) });
  const full = await setup({ env: { PATH: ok.env.PATH } });
  refusal(
    await invoke(full.service, full.sessionID, "work_link", { ref: "not a ref" }),
    "valid GitHub issue or pull request reference",
  );
  const links = Array.from({ length: 50 }, (_, index) => ({
    ref: `Acme/Widget#${index + 1}`,
    kind: "pr" as const,
    title: `Link ${index + 1}`,
    added: 1_700_000_000_000 + index,
  }));
  await full.service.client.session.update({
    sessionID: full.sessionID,
    metadata: metadata(seedRecord(full.sessionID, links)),
  });
  refusal(
    await invoke(full.service, full.sessionID, "work_link", { ref: "Acme/Widget#99" }),
    "at most 50 links",
  );
}, 90_000);

test("work_link refuses a parent cycle", async () => {
  const fake = await fakeGh({ ...LOGGED_IN, ...graphql({ title: "Add the card" }) });
  const { service, sessionID } = await setup({ env: { PATH: fake.env.PATH } });
  const links = [
    { ref: "Acme/Widget#1", kind: "issue" as const, title: "Parent", added: 1 },
    {
      ref: "Acme/Widget#2",
      kind: "pr" as const,
      title: "Child",
      added: 2,
      parent: "Acme/Widget#1",
    },
  ];
  await service.client.session.update({
    sessionID,
    metadata: metadata(seedRecord(sessionID, links)),
  });
  refusal(
    await invoke(service, sessionID, "work_link", {
      ref: "Acme/Widget#1",
      parent: "Acme/Widget#2",
    }),
    "cycle",
  );
  expect((await stored(service.client, sessionID))?.links).toEqual(links);
}, 60_000);

test("work_unlink removes nested links and returns the removed refs", async () => {
  const fake = await fakeGh({ ...LOGGED_IN });
  const { service, sessionID } = await setup({ env: { PATH: fake.env.PATH } });
  const links = [
    { ref: "Acme/Widget#1", kind: "issue" as const, title: "Parent", added: 1 },
    {
      ref: "Acme/Widget#2",
      kind: "pr" as const,
      title: "Child",
      added: 2,
      parent: "Acme/Widget#1",
    },
    {
      ref: "Acme/Widget#3",
      kind: "pr" as const,
      title: "Grandchild",
      added: 3,
      parent: "Acme/Widget#2",
    },
    { ref: "Acme/Widget#4", kind: "pr" as const, title: "Other", added: 4 },
  ];
  await service.client.session.update({
    sessionID,
    metadata: metadata(seedRecord(sessionID, links)),
  });
  const removed = output(await invoke(service, sessionID, "work_unlink", { ref: "acme/widget#1" }));
  expect(new Set(removed.removed as string[])).toEqual(
    new Set(["Acme/Widget#1", "Acme/Widget#2", "Acme/Widget#3"]),
  );
  expect((await stored(service.client, sessionID))?.links.map((link) => link.ref)).toEqual([
    "Acme/Widget#4",
  ]);
  // An unlinked ref returns an empty array and is not an error.
  expect(output(await invoke(service, sessionID, "work_unlink", { ref: "Acme/Widget#1" }))).toEqual(
    {
      removed: [],
    },
  );
  // A nested ref removes only itself and what is under it.
  expect(output(await invoke(service, sessionID, "work_unlink", { ref: "Acme/Widget#4" }))).toEqual(
    {
      removed: ["Acme/Widget#4"],
    },
  );
}, 60_000);

test("the tools do not hang or throw when gh and git are absent", async () => {
  const empty = await mkdtemp(join(tmpdir(), "work-tools-empty-"));
  cleanups.push(() => rm(empty, { recursive: true, force: true }));
  const { service, sessionID } = await setup({ env: { PATH: empty } });
  const started = Date.now();
  const added = output(
    await invoke(service, sessionID, "needs_user", { title: "Works without tools" }),
  );
  expect(added.id).toBeString();
  expect(output(await invoke(service, sessionID, "needs_user_done", { id: added.id }))).toEqual({
    resolved: true,
  });
  refusal(
    await invoke(service, sessionID, "work_link", { ref: "Acme/Widget#12" }),
    "gh isn't installed",
  );
  refusal(await invoke(service, sessionID, "work_link", { ref: "#12" }), "no GitHub remote");
  expect(
    output(await invoke(service, sessionID, "work_unlink", { ref: "Acme/Widget#12" })),
  ).toEqual({
    removed: [],
  });
  expect(Date.now() - started).toBeLessThan(15_000);
}, 60_000);

test("a long GitHub title is truncated to 120 code points with a trailing ellipsis", async () => {
  const long = "A".repeat(200);
  const fake = await fakeGh({ ...LOGGED_IN, ...graphql({ title: long }) });
  const { service, sessionID } = await setup({ env: { PATH: fake.env.PATH } });
  const result = output(await invoke(service, sessionID, "work_link", { ref: "Acme/Widget#12" }));
  const title = Array.from(String(result.title));
  expect(title).toHaveLength(120);
  expect(title.at(-1)).toBe("…");
  expect(String(result.title)).toBe("A".repeat(119) + "…");
  const record = await stored(service.client, sessionID);
  expect(record?.links[0]?.title).toBe("A".repeat(119) + "…");
}, 60_000);

test("a nested link through the tool stores its parent and unlinking the parent removes it", async () => {
  const fake = await fakeGh({
    ...LOGGED_IN,
    "api graphql": {
      stdout: JSON.stringify({
        data: {
          repository: {
            nameWithOwner: "Acme/Widget",
            issueOrPullRequest: {
              __typename: "PullRequest",
              title: "Child item",
              url: "https://github.com/Acme/Widget/pull/2",
              state: "OPEN",
              isDraft: false,
              merged: false,
            },
          },
        },
      }),
    },
  });
  const { service, sessionID } = await setup({ env: { PATH: fake.env.PATH } });
  const parent = output(await invoke(service, sessionID, "work_link", { ref: "Acme/Widget#1" }));
  expect(parent).toMatchObject({ ref: "Acme/Widget#1" });
  const child = output(
    await invoke(service, sessionID, "work_link", {
      ref: "Acme/Widget#2",
      parent: "Acme/Widget#1",
    }),
  );
  expect(child).toMatchObject({ ref: "Acme/Widget#2", parent: "Acme/Widget#1" });
  const record = await stored(service.client, sessionID);
  expect(record?.links.map((link) => ({ ref: link.ref, parent: link.parent }))).toEqual([
    { ref: "Acme/Widget#1", parent: undefined },
    { ref: "Acme/Widget#2", parent: "Acme/Widget#1" },
  ]);
  const removed = output(await invoke(service, sessionID, "work_unlink", { ref: "Acme/Widget#1" }));
  expect(new Set(removed.removed as string[])).toEqual(new Set(["Acme/Widget#1", "Acme/Widget#2"]));
  expect((await stored(service.client, sessionID))?.links).toEqual([]);
}, 60_000);

test("no-op tool writes leave metadata and rev untouched and never create a record", async () => {
  const fake = await fakeGh({ ...LOGGED_IN });
  const { service, sessionID } = await setup({ env: { PATH: fake.env.PATH } });
  const empty = await service.client.session.get({ sessionID });
  // Unlinking an unlinked ref on a session with no record: no record is created.
  expect(
    output(await invoke(service, sessionID, "work_unlink", { ref: "Acme/Widget#99" })),
  ).toEqual({
    removed: [],
  });
  expect(await stored(service.client, sessionID)).toBeNull();
  expect(JSON.stringify((await service.client.session.get({ sessionID })).metadata)).toBe(
    JSON.stringify(empty.metadata),
  );
  // Resolving an unknown need likewise.
  expect(output(await invoke(service, sessionID, "needs_user_done", { id: "need_nope" }))).toEqual({
    resolved: false,
  });
  expect(await stored(service.client, sessionID)).toBeNull();

  const work = seedRecord(
    sessionID,
    [
      { ref: "Acme/Widget#1", kind: "issue", title: "Parent", added: 1 },
      { ref: "Acme/Widget#2", kind: "pr", title: "Child", added: 2, parent: "Acme/Widget#1" },
    ],
    [
      {
        id: "need_a",
        title: "Need",
        messageID: "msg_1",
        callID: "call_1",
        created: 3,
      },
    ],
  );
  await service.client.session.update({ sessionID, metadata: metadata(work) });
  const before = JSON.stringify((await service.client.session.get({ sessionID })).metadata);
  expect(output(await invoke(service, sessionID, "work_unlink", { ref: "Acme/Other#7" }))).toEqual({
    removed: [],
  });
  expect(
    output(await invoke(service, sessionID, "needs_user_done", { id: "need_missing" })),
  ).toEqual({
    resolved: false,
  });
  expect(JSON.stringify((await service.client.session.get({ sessionID })).metadata)).toBe(before);
  expect((await stored(service.client, sessionID))?.rev).toBe(1);
}, 60_000);
