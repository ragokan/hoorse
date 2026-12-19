import { afterAll, afterEach, expect, test } from "bun:test";
import { string, object } from "../delegation/values.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { OpenCodeClient, JsonValue } from "@opencode/client";
import type { Fixture, FixtureOptions } from "../delegation/fixture-service.js";
import { sharedServices } from "../delegation/shared-service.js";
import { callTool, findScriptedCall, messageIDs } from "../delegation/fixture-tools.js";
import { eventually } from "../../test-utils/fixtures.js";
import { installFakeGh, type FakeGhReply } from "./fake-gh.js";
import { runGit, githubRemote } from "./git.js";
import { readWork, type WorkRecord } from "./shared.js";
import { workMetadata } from "./writer.js";

const shared = sharedServices();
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

// One folder on the PATH of the cases that share a service: each case rewrites the script the
// folder's `gh` runs, and the next call reads it. The plugin remembers gh's sign-in for a minute
// per process, so a case that signs out has a folder, and a service, of its own.
const ghFolders = new Map<string, string>();
// A PATH with no `gh` and no `git` in it, for the cases that run without them.
let emptyFolder: string | undefined;
afterAll(async () => {
  for (const folder of [...ghFolders.values(), emptyFolder])
    if (folder) await rm(folder, { recursive: true, force: true });
});

async function noTools() {
  return (emptyFolder ??= await mkdtemp(join(tmpdir(), "work-tools-empty-")));
}

async function fakeGh(script: Record<string, FakeGhReply | FakeGhReply[]>, folder = "signed-in") {
  if (!ghFolders.has(folder))
    ghFolders.set(folder, await mkdtemp(join(tmpdir(), "work-tools-gh-")));
  return installFakeGh(ghFolders.get(folder)!, script);
}

async function setup(options: FixtureOptions = {}) {
  const service = await shared(options);
  cleanups.push(() => shared.release(service));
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

function output(state: Awaited<ReturnType<typeof callTool>>): Record<string, unknown> {
  expect(state.status).toBe("completed");
  if (state.status !== "completed" || state.content[0]?.type !== "text")
    throw new Error("Missing result");
  return JSON.parse(state.content[0].text);
}

function refusal(state: Awaited<ReturnType<typeof callTool>>, text: string) {
  expect(state.status).toBe("error");
  expect(JSON.stringify(state)).toContain(text);
}

async function stored(client: OpenCodeClient, sessionID: string): Promise<WorkRecord | null> {
  return readWork(await client.session.get({ sessionID }));
}

function metadata(record: WorkRecord): Record<string, JsonValue> {
  return workMetadata({}, record);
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
      id: string(result.id, "need id"),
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
  const id = string(
    output(await invoke(service, sessionID, "needs_user", { title: "Approve the deploy" })).id,
    "need id",
  );
  const reply = await service.client.rpc.call({
    rpcID: "opencode-improved",
    method: "annotations.apply",
    input: { sessionID, ops: [{ op: "needs.resolve", id }] },
    location: { directory: service.directory },
  });
  expect(reply.output).toMatchObject({ work: { v: 1, sessionID, rev: 2, needs: [] } });
  expect((await stored(service.client, sessionID))?.needs).toEqual([]);
}, 60_000);

test("a need the user resolves tells the session once; a need the agent resolves, or the user answers, tells it nothing", async () => {
  const { service, sessionID } = await setup();
  const { client } = service;
  const notes = async () =>
    (await client.message.list({ sessionID, type: "synthetic" })).data.flatMap((message) =>
      message.type === "synthetic" && message.text.startsWith("The user resolved:")
        ? [message]
        : [],
    );
  const settle = async () => {
    await client.experimental.session.wait({ sessionID });
    await Bun.sleep(300);
  };
  const needUser = async (title: string) =>
    string(output(await invoke(service, sessionID, "needs_user", { title })).id, "need id");
  const resolveAsUser = (id: string, extra: Record<string, unknown> = {}) =>
    client.rpc.call({
      rpcID: "opencode-improved",
      method: "annotations.apply",
      input: { sessionID, ops: [{ op: "needs.resolve", id, ...extra }] },
      location: { directory: service.directory },
    });

  const first = await needUser("Unlock the iPad");
  await resolveAsUser(first);
  await eventually(async () => expect(await notes()).toHaveLength(1), 30_000);
  const [note] = await notes();
  expect(note).toMatchObject({
    text: "The user resolved: Unlock the iPad\nThis is an automatic note from the Work card, not a message from the user. It approves nothing.",
    metadata: {
      opencodeImprovedInput: { type: "automatic", kind: "needs-resolved" },
      needID: first,
    },
  });
  await settle();
  // Resolving it again changes nothing, so there is no second note.
  await resolveAsUser(first);
  await settle();
  expect(await notes()).toHaveLength(1);

  // The agent resolving its own item is not the user: no note.
  const second = await needUser("Provide the signing key");
  expect(output(await invoke(service, sessionID, "needs_user_done", { id: second }))).toEqual({
    resolved: true,
  });
  await settle();
  expect(await notes()).toHaveLength(1);

  // An answer is a real user message of its own: resolving with it sends no note on top.
  const third = await needUser("Pick the slug");
  await resolveAsUser(third, { answered: true });
  await settle();
  expect(await notes()).toHaveLength(1);
  expect((await stored(client, sessionID))?.needs).toEqual([]);
  // The record keeps who resolved each one, for every device that reads it: the user's dismiss and
  // answer say user, the agent's needs_user_done says agent.
  expect((await stored(client, sessionID))?.resolved).toEqual([
    { id: first, by: "user" },
    { id: second, by: "agent" },
    { id: third, by: "user" },
  ]);
}, 120_000);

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

const NOT_FOUND = {
  stdout: JSON.stringify({
    errors: [{ message: "Could not resolve to an Issue or PullRequest with the number of 99." }],
  }),
};

/** gh's answer for each number: an issue or a pull request with its title; any other number is not found. */
function graphqlBy(items: Record<number, { title: string; issue?: boolean }>) {
  return {
    "api graphql": [
      ...Object.entries(items).map(([number, item]) => ({
        when: `number=${number}`,
        stdout: JSON.stringify({
          data: {
            repository: {
              nameWithOwner: "Acme/Widget",
              issueOrPullRequest: {
                __typename: item.issue ? "Issue" : "PullRequest",
                title: item.title,
                url: `https://github.com/Acme/Widget/${item.issue ? "issues" : "pull"}/${number}`,
                state: "OPEN",
                isDraft: false,
                merged: false,
              },
            },
          },
        }),
      })),
      NOT_FOUND,
    ],
  };
}

const EDIT = "edit_work_items";

interface Edit extends Record<string, unknown> {
  add?: unknown[];
  remove?: string[];
}

function edit(service: Fixture, sessionID: string, args: Edit) {
  return invoke(service, sessionID, EDIT, args);
}

/** The five fields `edit_work_items` answers a pull request or an issue with. */
const item = (ref: string, kind: "pr" | "issue", title: string, extra: object = {}) => ({
  ref,
  kind,
  title,
  url: `https://github.com/${ref.replace("#", kind === "pr" ? "/pull/" : "/issues/")}`,
  ...extra,
});

const NOTHING = { added: [], updated: [], removed: [], refused: [] };

test("edit_work_items resolves kind and title through gh, records provenance, and reports an update as one", async () => {
  const fake = await fakeGh({ ...LOGGED_IN, ...graphql({ title: "Add the card" }) });
  const { service, sessionID } = await setup({ env: { PATH: fake.env.PATH } });
  const before = await messageIDs(service.client, sessionID);
  const args = { add: ["https://github.com/acme/widget/pull/12"] };
  const state = await edit(service, sessionID, args);
  expect(output(state)).toEqual({
    ...NOTHING,
    added: [item("Acme/Widget#12", "pr", "Add the card")],
  });
  const history = await service.client.session.context({ sessionID });
  const entry = findScriptedCall(history, before, EDIT, args);
  const message = history.find((m) =>
    m.type === "assistant"
      ? m.content.some((part) => part.type === "tool" && part.id === entry!.id)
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

  // Adding it again is an update that changes nothing: one link, the same provenance, no write.
  const snapshot = JSON.stringify((await service.client.session.get({ sessionID })).metadata);
  const again = output(await edit(service, sessionID, { add: ["Acme/Widget#12"] }));
  expect(again).toEqual({ ...NOTHING, updated: [item("Acme/Widget#12", "pr", "Add the card")] });
  expect((await stored(service.client, sessionID))?.links).toHaveLength(1);
  expect((await stored(service.client, sessionID))?.rev).toBe(1);
  expect(JSON.stringify((await service.client.session.get({ sessionID })).metadata)).toBe(snapshot);
  expect((await stored(service.client, sessionID))?.links[0]).toMatchObject({
    messageID: message!.id,
    callID: entry!.id,
  });

  // An unknown parent and a self parent are refused for their item; nothing is written.
  expect(
    output(
      await edit(service, sessionID, {
        add: [
          { ref: "acme/widget#34", parent: "acme/other#1" },
          { ref: "acme/widget#12", parent: "acme/widget#12" },
        ],
      }),
    ),
  ).toEqual({
    ...NOTHING,
    refused: [
      { ref: "acme/widget#34", reason: "Link the parent first" },
      { ref: "acme/widget#12", reason: "A link can't be nested under itself" },
    ],
  });
  expect((await stored(service.client, sessionID))?.rev).toBe(1);
  expect(fake.calls().some((call) => call[0] === "api" && call[1] === "graphql")).toBe(true);
}, 60_000);

test("edit_work_items with #123 uses the folder's GitHub remote, and refuses that item without one", async () => {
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
  const result = output(await edit(service, sessionID, { add: ["#12"] }));
  expect(result).toEqual({
    ...NOTHING,
    added: [
      {
        ref: "Acme/Widget#12",
        kind: "issue",
        title: "Short ref issue",
        url: "https://github.com/Acme/Widget/pull/12",
      },
    ],
  });
  await rm(join(service.directory, ".git"), { recursive: true, force: true });
  const refused = output(await edit(service, sessionID, { add: ["#13"] }));
  expect(refused.refused).toEqual([
    {
      ref: "#13",
      reason:
        "That's a short ref, but this folder has no GitHub remote; use owner/repo#123 instead",
    },
  ]);
}, 60_000);

test("edit_work_items refuses an item with a plain reason: no gh, signed out, not found, junk and 50 links", async () => {
  // No gh at all: PATH is an empty directory.
  const empty = await noTools();
  const noGh = await setup({ env: { PATH: empty } });
  expect(output(await edit(noGh.service, noGh.sessionID, { add: ["Acme/Widget#12"] }))).toEqual({
    ...NOTHING,
    refused: [{ ref: "Acme/Widget#12", reason: "gh isn't installed on this host" }],
  });
  expect(await stored(noGh.service.client, noGh.sessionID)).toBeNull();
  cleanups.push(() => shared.release(noGh.service));

  const signedOut = await fakeGh(
    {
      "auth status": {
        stderr: "You are not logged in to github.com. Run gh auth login\n",
        code: 1,
      },
    },
    "signed-out",
  );
  const out = await setup({ env: { PATH: signedOut.env.PATH } });
  expect(
    output(await edit(out.service, out.sessionID, { add: ["Acme/Widget#12"] })).refused,
  ).toEqual([{ ref: "Acme/Widget#12", reason: "gh isn't signed in on this host" }]);

  const notFound = await fakeGh({ ...LOGGED_IN, "api graphql": NOT_FOUND });
  const missing = await setup({ env: { PATH: notFound.env.PATH } });
  expect(
    JSON.stringify(
      output(await edit(missing.service, missing.sessionID, { add: ["Acme/Widget#99"] })),
    ),
  ).toContain("was not found");

  const ok = await fakeGh({ ...LOGGED_IN, ...graphql({ title: "Add the card" }) });
  const full = await setup({ env: { PATH: ok.env.PATH } });
  expect(
    JSON.stringify(output(await edit(full.service, full.sessionID, { add: ["not a ref"] }))),
  ).toContain("valid GitHub issue or pull request reference");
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
  expect(
    JSON.stringify(output(await edit(full.service, full.sessionID, { add: ["Acme/Widget#99"] }))),
  ).toContain("at most 50 links");

  // A call that asks for nothing, or for too much (the schema's maxItems), is refused as a whole.
  refusal(await edit(full.service, full.sessionID, {}), "Nothing to do");
  refusal(await edit(full.service, full.sessionID, { add: [] }), "Nothing to do");
  refusal(
    await edit(full.service, full.sessionID, {
      remove: Array.from({ length: 21 }, (_, index) => `Acme/Widget#${index + 1}`),
    }),
    "at most 20",
  );
}, 90_000);

test("edit_work_items refuses a parent cycle, in the record and inside one call", async () => {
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
  expect(
    output(
      await edit(service, sessionID, {
        add: [
          { ref: "Acme/Widget#1", parent: "Acme/Widget#2" },
          { ref: "Acme/Widget#5", parent: "Acme/Widget#6" },
          { ref: "Acme/Widget#6", parent: "Acme/Widget#5" },
        ],
      }),
    ),
  ).toEqual({
    ...NOTHING,
    refused: [
      { ref: "Acme/Widget#1", reason: "That parent would create a cycle" },
      { ref: "Acme/Widget#6", reason: "Link the parent first" },
      { ref: "Acme/Widget#5", reason: "Link the parent first" },
    ],
  });
  expect((await stored(service.client, sessionID))?.links).toEqual(links);
}, 60_000);

test("edit_work_items removes nested links and returns the removed refs, and skips what is not linked", async () => {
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
  const removed = output(await edit(service, sessionID, { remove: ["acme/widget#1"] }));
  expect(removed).toEqual({
    ...NOTHING,
    removed: ["Acme/Widget#1", "Acme/Widget#2", "Acme/Widget#3"],
  });
  expect((await stored(service.client, sessionID))?.links.map((link) => link.ref)).toEqual([
    "Acme/Widget#4",
  ]);
  // An unlinked ref is skipped, not refused; a ref that is no ref is refused.
  expect(output(await edit(service, sessionID, { remove: ["Acme/Widget#1"] }))).toEqual(NOTHING);
  expect(output(await edit(service, sessionID, { remove: ["nonsense"] })).refused).toEqual([
    {
      ref: "nonsense",
      reason:
        "That isn't a valid GitHub issue or pull request reference; use #123, owner/repo#123 or a GitHub URL",
    },
  ]);
  expect(output(await edit(service, sessionID, { remove: ["Acme/Widget#4"] }))).toEqual({
    ...NOTHING,
    removed: ["Acme/Widget#4"],
  });
}, 60_000);

test("edit_work_items takes issues and pull requests in one call, a parent after its child, and a bad ref does not stop the rest", async () => {
  const fake = await fakeGh({
    ...LOGGED_IN,
    ...graphqlBy({
      1: { title: "Better Auth reads", issue: true },
      2: { title: "Sign-in and admin search" },
      3: { title: "Add the card" },
    }),
  });
  const { service, sessionID } = await setup({ env: { PATH: fake.env.PATH } });
  const result = output(
    await edit(service, sessionID, {
      add: [
        { ref: "Acme/Widget#2", parent: "Acme/Widget#1" },
        "Acme/Widget#3",
        "Acme/Widget#99",
        "Acme/Widget#1",
        "not a ref",
      ],
    }),
  );
  expect(result).toEqual({
    ...NOTHING,
    added: [
      item("Acme/Widget#1", "issue", "Better Auth reads"),
      item("Acme/Widget#2", "pr", "Sign-in and admin search", { parent: "Acme/Widget#1" }),
      item("Acme/Widget#3", "pr", "Add the card"),
    ],
    refused: [
      {
        ref: "not a ref",
        reason:
          "That isn't a valid GitHub issue or pull request reference; use #123, owner/repo#123 or a GitHub URL",
      },
      { ref: "Acme/Widget#99", reason: "That GitHub issue or pull request was not found" },
    ],
  });
  const record = await stored(service.client, sessionID);
  expect(record?.rev).toBe(1);
  expect(record?.links.map((link) => [link.ref, link.kind, link.parent])).toEqual([
    ["Acme/Widget#1", "issue", undefined],
    ["Acme/Widget#2", "pr", "Acme/Widget#1"],
    ["Acme/Widget#3", "pr", undefined],
  ]);
}, 60_000);

test("edit_work_items adds and removes in one call, in one write", async () => {
  const fake = await fakeGh({ ...LOGGED_IN, ...graphqlBy({ 3: { title: "Add the card" } }) });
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
    { ref: "Acme/Widget#4", kind: "pr" as const, title: "Other", added: 4 },
  ];
  await service.client.session.update({
    sessionID,
    metadata: metadata(seedRecord(sessionID, links)),
  });
  const result = output(
    await edit(service, sessionID, { remove: ["Acme/Widget#1"], add: ["Acme/Widget#3"] }),
  );
  expect(result).toEqual({
    ...NOTHING,
    added: [item("Acme/Widget#3", "pr", "Add the card")],
    removed: ["Acme/Widget#1", "Acme/Widget#2"],
  });
  const record = await stored(service.client, sessionID);
  expect(record?.links.map((link) => link.ref)).toEqual(["Acme/Widget#4", "Acme/Widget#3"]);
  expect(record?.rev).toBe(2);
}, 60_000);

test("the tools do not hang or throw when gh and git are absent", async () => {
  const empty = await noTools();
  const { service, sessionID } = await setup({ env: { PATH: empty } });
  const started = Date.now();
  const added = output(
    await invoke(service, sessionID, "needs_user", { title: "Works without tools" }),
  );
  expect(added.id).toBeString();
  expect(output(await invoke(service, sessionID, "needs_user_done", { id: added.id }))).toEqual({
    resolved: true,
  });
  expect(output(await edit(service, sessionID, { add: ["Acme/Widget#12"] })).refused).toEqual([
    { ref: "Acme/Widget#12", reason: "gh isn't installed on this host" },
  ]);
  expect(JSON.stringify(output(await edit(service, sessionID, { add: ["#12"] })))).toContain(
    "no GitHub remote",
  );
  expect(output(await edit(service, sessionID, { remove: ["Acme/Widget#12"] }))).toEqual(NOTHING);
  expect(Date.now() - started).toBeLessThan(15_000);
}, 60_000);

test("a long GitHub title is truncated to 120 code points with a trailing ellipsis", async () => {
  const long = "A".repeat(200);
  const fake = await fakeGh({ ...LOGGED_IN, ...graphql({ title: long }) });
  const { service, sessionID } = await setup({ env: { PATH: fake.env.PATH } });
  const result = output(await edit(service, sessionID, { add: ["Acme/Widget#12"] }));
  if (!Array.isArray(result.added)) throw new Error("Missing added items");
  const title = Array.from(string(object(result.added[0]).title, "title"));
  expect(title).toHaveLength(120);
  expect(title.at(-1)).toBe("…");
  const record = await stored(service.client, sessionID);
  expect(record?.links[0]?.title).toBe("A".repeat(119) + "…");
}, 60_000);

test("no-op tool writes leave metadata and rev untouched and never create a record", async () => {
  const fake = await fakeGh({ ...LOGGED_IN });
  const { service, sessionID } = await setup({ env: { PATH: fake.env.PATH } });
  const empty = await service.client.session.get({ sessionID });
  // Removing an unlinked ref on a session with no record: no record is created.
  expect(output(await edit(service, sessionID, { remove: ["Acme/Widget#99"] }))).toEqual(NOTHING);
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
  expect(output(await edit(service, sessionID, { remove: ["Acme/Other#7"] }))).toEqual(NOTHING);
  expect(
    output(await invoke(service, sessionID, "needs_user_done", { id: "need_missing" })),
  ).toEqual({
    resolved: false,
  });
  expect(JSON.stringify((await service.client.session.get({ sessionID })).metadata)).toBe(before);
  expect((await stored(service.client, sessionID))?.rev).toBe(1);
}, 60_000);
