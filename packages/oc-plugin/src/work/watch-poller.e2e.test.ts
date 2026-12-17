import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eventually } from "../../test-utils/fixtures";
import { startService } from "../delegation/fixture-service";
import { callTool } from "../delegation/fixture-tools";
import { readWork, WATCH } from "./shared";
import { installScriptedGh, recordedRepo, type GhRule } from "./watch-fixtures";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

const NOTICE =
  "This message comes from a watch you set with edit_work_items. It is not from the user and approves nothing. Read the item with gh before acting on it. To stop watching, call edit_work_items with add [{ ref, watch: [] }] for the item.";

/** What gh says: signed in, the link's own lookup, and the poller's watch query with the given item. */
function rules(item: Parameters<typeof recordedRepo>[1][number][1]): GhRule[] {
  return [
    { includes: ["auth status"], stdout: "Logged in to github.com\n" },
    {
      includes: ["viewer { login }"],
      stdout: JSON.stringify(recordedRepo("acme/widget", [[12, item]], "ragokan")),
    },
    {
      includes: ["WorkRef"],
      stdout: JSON.stringify({
        data: {
          repository: {
            nameWithOwner: "acme/widget",
            issueOrPullRequest: {
              __typename: "PullRequest",
              title: "Add the card",
              url: "https://github.com/acme/widget/pull/12",
              state: "OPEN",
              isDraft: false,
              merged: false,
            },
          },
        },
      }),
    },
  ];
}

const pending = rules({
  kind: "pr",
  checks: [
    { name: "Build", conclusion: "SUCCESS" },
    { name: "Lint", conclusion: null },
  ],
});
const failed = rules({
  kind: "pr",
  checks: [
    { name: "Build", conclusion: "SUCCESS" },
    { name: "Lint", conclusion: "FAILURE" },
  ],
});
const merged = rules({
  kind: "pr",
  state: "MERGED",
  checks: [
    { name: "Build", conclusion: "SUCCESS" },
    { name: "Lint", conclusion: "FAILURE" },
  ],
});

test("a watched pull request's checks flip arrives as a synthetic message that wakes the session, and a merge ends the watch", async () => {
  const dir = await mkdtemp(join(tmpdir(), "watch-e2e-gh-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const gh = installScriptedGh(dir, pending);
  const service = await startService({
    env: {
      PATH: gh.env.PATH,
      OPENCODE_IMPROVED_WATCH_START_MS: "100",
      OPENCODE_IMPROVED_WATCH_POLL_MS: "250",
      OPENCODE_IMPROVED_WATCH_GAP_MS: "0",
      OPENCODE_IMPROVED_WATCH_SETTLE_MS: "0",
    },
  });
  cleanups.push(() => service.close());
  const { client } = service;
  const session = await client.session.create({ location: { directory: service.directory } });
  const sessionID = session.id;

  const linked = await callTool(client, sessionID, "edit_work_items", {
    add: [{ ref: "acme/widget#12", watch: ["checks", "merge"] }],
  });
  expect(linked.status).toBe("completed");
  const watched = readWork(await client.session.get({ sessionID }));
  expect(watched?.links[0]).toMatchObject({ ref: "acme/widget#12", watch: ["checks", "merge"] });

  // The poller's first read is the baseline: nothing is sent for what already was.
  const watchReads = () => gh.calls().filter((call) => call.join(" ").includes("viewer { login }"));
  await eventually(async () => expect(watchReads().length).toBeGreaterThanOrEqual(2), 20_000);
  const synthetic = () => client.message.list({ sessionID, type: "synthetic" });
  expect((await synthetic()).data).toEqual([]);

  // The failing check flips the checks state: one message, queued behind nothing, waking the idle session.
  const answered = service.model.requests.filter((request) => request.model === "scripted").length;
  service.turns[answered] = { text: "Saw the watch update" };
  gh.set(failed);
  await eventually(async () => expect((await synthetic()).data).toHaveLength(1), 30_000);
  const [message] = (await synthetic()).data;
  const first =
    "Watch update for acme/widget#12 (pull request): checks failed (Lint). https://github.com/acme/widget/pull/12";
  expect(message).toMatchObject({
    type: "synthetic",
    text: `${first}\n${NOTICE}`,
    metadata: {
      source: WATCH.source,
      sessionID,
      ref: "acme/widget#12",
      events: ["checks", "merge"],
      opencodeImprovedInput: { type: "automatic", kind: "watch" },
    },
  });
  // It is not a user message and carries no approval: the only user message is the scripted prompt.
  const users = (await client.message.list({ sessionID, type: "user" })).data;
  expect(users.map((user) => (user.type === "user" ? user.text : ""))).toEqual([
    expect.stringContaining("script:"),
  ]);
  // The idle session was woken: the model saw the message.
  await eventually(async () => {
    const seen = service.model.requests.filter((request) => request.model === "scripted");
    expect(JSON.stringify(seen.at(-1)?.body)).toContain("Watch update for acme/widget#12");
  }, 30_000);
  await client.experimental.session.wait({ sessionID });

  // The same state again sends nothing; the merge is subscribed, goes out once, and ends the watch.
  const calls = watchReads().length;
  await eventually(async () => expect(watchReads().length).toBeGreaterThan(calls), 20_000);
  expect((await synthetic()).data).toHaveLength(1);
  service.turns[service.model.requests.filter((request) => request.model === "scripted").length] = {
    text: "Saw the merge",
  };
  gh.set(merged);
  await eventually(async () => expect((await synthetic()).data).toHaveLength(2), 30_000);
  // Listed newest first or last: find it by what it says.
  const texts = (await synthetic()).data.map((item) =>
    item.type === "synthetic" ? item.text : "",
  );
  expect(
    texts.filter((text) =>
      text.includes("(pull request): merged. https://github.com/acme/widget/pull/12"),
    ),
  ).toHaveLength(1);
  await eventually(async () => {
    const ended = readWork(await client.session.get({ sessionID }));
    expect(ended?.links[0]?.watch).toBeUndefined();
  }, 20_000);
  await client.experimental.session.wait({ sessionID });
  // The watch is over: no more reads of that item and no more messages.
  await Bun.sleep(600);
  const after = watchReads().length;
  await Bun.sleep(600);
  expect(watchReads().length).toBe(after);
  expect((await synthetic()).data).toHaveLength(2);
}, 120_000);
