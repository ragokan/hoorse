import { afterEach, expect, test } from "bun:test";
import { mkdir, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import type { JsonValue } from "@opencode/client";
import { requests, improvedPlugin } from "../../test-utils/fixtures";
import { startOpenCode, type OpenCodeService } from "../../test-utils/opencode";
import { startFakeModel } from "../../test-utils/opencode-model";
import { installFakeGh } from "./fake-gh";
import { createPlainFolder, createWorkTreeFixture, fixtureRoot } from "./repo-fixtures";
import { WORK_KEY, type WorkRecord, type WorkStateResponse } from "./shared";

const roots: string[] = [];
const services: OpenCodeService[] = [];
const models: ReturnType<typeof startFakeModel>[] = [];

afterEach(async () => {
  for (const service of services.splice(0)) await service.stop();
  for (const model of models.splice(0)) await model.stop();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function scratch(prefix: string) {
  const root = await fixtureRoot(prefix);
  roots.push(root);
  return root;
}

async function serviceWith(options: {
  path?: string;
  env?: Record<string, string>;
}): Promise<OpenCodeService> {
  const model = startFakeModel({ turns: [{ text: "ok" }] });
  models.push(model);
  const service = await startOpenCode({
    config: model.config,
    plugins: [improvedPlugin],
    plain: {
      env: {
        ...(options.path ? { PATH: options.path } : {}),
        ...options.env,
      },
    },
  });
  services.push(service);
  return service;
}

function recordFor(sessionID: string): WorkRecord {
  return {
    v: 1,
    sessionID,
    rev: 1,
    links: [
      {
        ref: "acme/widget#680",
        kind: "pr",
        title: "Add the card",
        added: 1_700_000_000_000,
        messageID: "msg_link",
        callID: "call_link",
        agent: "Build",
      },
      {
        ref: "acme/widget#675",
        kind: "issue",
        title: "Better Auth reads",
        added: 1_700_000_000_001,
      },
    ],
    needs: [],
  };
}

const graphqlOk = {
  data: {
    repository: {
      nameWithOwner: "acme/widget",
      r0: {
        __typename: "PullRequest",
        title: "Add the card",
        url: "https://github.com/acme/widget/pull/680",
        state: "OPEN",
        isDraft: false,
        merged: false,
        reviewDecision: "REVIEW_REQUIRED",
        mergeStateStatus: "BLOCKED",
        mergeable: "MERGEABLE",
        baseRefName: "main",
        headRefName: "feature/card",
        statusCheckRollup: {
          contexts: {
            nodes: [
              { __typename: "CheckRun", name: "lint", status: "COMPLETED", conclusion: "SUCCESS" },
              { __typename: "CheckRun", name: "unit", status: "COMPLETED", conclusion: "FAILURE" },
            ],
          },
        },
      },
      r1: {
        __typename: "Issue",
        title: "Better Auth reads",
        url: "https://github.com/acme/widget/issues/675",
        state: "OPEN",
      },
      pr: {
        nodes: [
          {
            number: 681,
            title: "Branch PR",
            url: "https://github.com/acme/widget/pull/681",
            state: "OPEN",
            isDraft: false,
            merged: false,
            reviewDecision: "APPROVED",
            mergeStateStatus: "CLEAN",
            mergeable: "MERGEABLE",
            baseRefName: "main",
            headRefName: "feature/card",
            statusCheckRollup: {
              contexts: {
                nodes: [
                  {
                    __typename: "CheckRun",
                    name: "lint",
                    status: "COMPLETED",
                    conclusion: "SUCCESS",
                  },
                ],
              },
            },
          },
        ],
      },
    },
  },
};

test("work.state answers links with live state, the work tree and its branch PR from one GraphQL call, and keeps the stale value after gh fails", async () => {
  const root = await scratch("work-state-live-");
  const bin = join(root, "bin");
  const fake = installFakeGh(bin, {
    "auth status": { stdout: "Logged in to github.com\n" },
    "api graphql": { stdout: JSON.stringify(graphqlOk) },
  });
  const service = await serviceWith({
    path: fake.env.PATH,
    env: { OPENCODE_IMPROVED_WORK_CACHE_MS: "200" },
  });
  const fixture = await createWorkTreeFixture(service.root, "widget");
  const session = await service.client.session.create({
    location: { directory: fixture.dir },
  });
  const current = await service.client.session.get({ sessionID: session.id });
  await service.client.session.update({
    sessionID: session.id,
    metadata: {
      ...current.metadata,
      [WORK_KEY]: recordFor(session.id) as unknown as JsonValue,
    },
  });
  const api = requests(service);
  const state = (await api.rpc(fixture.dir, "work.state", {
    sessionID: session.id,
  })) as WorkStateResponse;

  expect(state.gh).toBe("ok");
  expect(state.links).toEqual({
    "acme/widget#680": {
      title: "Add the card",
      state: "open",
      url: "https://github.com/acme/widget/pull/680",
      review: "required",
      merge: "review",
      base: "main",
      checks: { passed: 1, total: 2, state: "fail", failed: ["unit"] },
      fetched: expect.any(Number),
      stale: false,
    },
    "acme/widget#675": {
      title: "Better Auth reads",
      state: "open",
      url: "https://github.com/acme/widget/issues/675",
      fetched: expect.any(Number),
      stale: false,
    },
  });
  expect(state.repo).toMatchObject({
    kind: "tree",
    checkout: {
      path: fixture.dir,
      name: "widget",
      rel: ".",
      branch: "feature/card",
      upstream: "backup/feature/card",
      ahead: 1,
      behind: 1,
      files: 2,
      added: 2,
      removed: 1,
      last: { sha: expect.any(String), subject: "Local change", at: expect.any(Number) },
      remote: "acme/widget",
      pr: {
        ref: "acme/widget#681",
        number: 681,
        state: "open",
        url: "https://github.com/acme/widget/pull/681",
        title: "Branch PR",
        checks: { passed: 1, total: 1, state: "pass" },
      },
    },
  });
  // One auth status check, then ONE GraphQL call for the two links and the branch PR.
  const calls = fake.calls();
  expect(calls).toHaveLength(2);
  expect(calls[0]).toEqual(["auth", "status"]);
  expect(calls[1]!.slice(0, 2)).toEqual(["api", "graphql"]);
  const query = calls[1]!.find((arg) => arg.startsWith("query=")) ?? "";
  expect(query).toContain("issueOrPullRequest(number: 680)");
  expect(query).toContain("issueOrPullRequest(number: 675)");
  expect(query).toContain('headRefName: "feature/card"');

  // After the cache TTL, gh starts failing: the last good link values stay, marked stale.
  installFakeGh(bin, {
    "auth status": { stdout: "Logged in to github.com\n" },
    "api graphql": { stderr: "HTTP 500: boom\n", code: 1 },
  });
  await Bun.sleep(260);
  const stale = (await api.rpc(fixture.dir, "work.state", {
    sessionID: session.id,
  })) as WorkStateResponse;
  expect(stale.gh).toBe("ok");
  expect(stale.links["acme/widget#680"]).toMatchObject({
    title: "Add the card",
    state: "open",
    stale: true,
  });
  expect(stale.links["acme/widget#675"]).toMatchObject({ title: "Better Auth reads", stale: true });
  expect(stale.repo).toMatchObject({
    kind: "tree",
    checkout: { pr: { ref: "acme/widget#681", number: 681 } },
  });
  // The failing refresh did attempt a GraphQL read (auth status stayed cached).
  expect(fake.calls().map((call) => call.slice(0, 2))).toEqual([["api", "graphql"]]);
}, 60_000);

test("a session with no record in a plain folder answers empty links, a null repo and ok gh; unknown sessions are session_not_found", async () => {
  const root = await scratch("work-state-plain-");
  const bin = join(root, "bin");
  const fake = installFakeGh(bin, {
    "auth status": { stdout: "Logged in to github.com\n" },
  });
  const service = await serviceWith({ path: fake.env.PATH });
  const folder = await createPlainFolder(service.root, "plain");
  const session = await service.client.session.create({ location: { directory: folder } });
  const api = requests(service);
  expect(await api.rpc(folder, "work.state", { sessionID: session.id })).toEqual({
    links: {},
    repo: null,
    gh: "ok",
  });
  // No GraphQL read was needed and no gh process ran beyond the auth check.
  expect(fake.calls().map((call) => call.slice(0, 2))).toEqual([["auth", "status"]]);
  await expect(
    service.client.rpc.call({
      rpcID: "opencode-improved",
      method: "work.state",
      input: { sessionID: "ses_missing" },
      location: { directory: folder },
    }),
  ).rejects.toMatchObject({ type: "work.policy", data: { code: "session_not_found" } });
}, 60_000);

test("gh missing on PATH: gh is missing, no gh process runs and links is empty while the work tree still reads from git", async () => {
  const root = await scratch("work-state-nogh-");
  // A PATH with the tools the child needs but no gh, so nothing real answers as gh.
  const bin = join(root, "nogh");
  await mkdir(bin, { recursive: true });
  const git = Bun.which("git");
  if (git) await symlink(git, join(bin, "git"));
  await symlink(process.execPath, join(bin, "bun"));
  // A fake gh exists on disk but is NOT on PATH: calls() must stay empty.
  const offPath = installFakeGh(join(root, "offpath"), {
    "auth status": { stdout: "Logged in\n" },
    "api graphql": { stdout: JSON.stringify(graphqlOk) },
  });
  const service = await serviceWith({ path: bin });
  const fixture = await createWorkTreeFixture(service.root, "widget");
  const session = await service.client.session.create({
    location: { directory: fixture.dir },
  });
  const current = await service.client.session.get({ sessionID: session.id });
  await service.client.session.update({
    sessionID: session.id,
    metadata: { ...current.metadata, [WORK_KEY]: recordFor(session.id) as unknown as JsonValue },
  });
  const api = requests(service);
  const state = (await api.rpc(fixture.dir, "work.state", {
    sessionID: session.id,
  })) as WorkStateResponse;
  expect(state.gh).toBe("missing");
  expect(state.links).toEqual({});
  expect(state.repo?.kind).toBe("tree");
  if (state.repo?.kind === "tree") {
    expect(state.repo.checkout.branch).toBe("feature/card");
    // Branch PR is unknown without a usable gh: omitted rather than null.
    expect(state.repo.checkout.pr).toBeUndefined();
  }
  expect(offPath.calls()).toEqual([]);
}, 60_000);

test("gh signed out: gh is signed-out, links is empty and no GraphQL process runs", async () => {
  const root = await scratch("work-state-out-");
  const bin = join(root, "bin");
  const fake = installFakeGh(bin, {
    "auth status": {
      stderr: "You are not logged in to github.com. Run gh auth login\n",
      code: 1,
    },
    "api graphql": { stdout: JSON.stringify(graphqlOk) },
  });
  const service = await serviceWith({ path: fake.env.PATH });
  const folder = await createPlainFolder(service.root, "plain");
  const session = await service.client.session.create({ location: { directory: folder } });
  const current = await service.client.session.get({ sessionID: session.id });
  await service.client.session.update({
    sessionID: session.id,
    metadata: { ...current.metadata, [WORK_KEY]: recordFor(session.id) as unknown as JsonValue },
  });
  const api = requests(service);
  const state = (await api.rpc(folder, "work.state", {
    sessionID: session.id,
  })) as WorkStateResponse;
  expect(state).toEqual({ links: {}, repo: null, gh: "signed-out" });
  expect(fake.calls()).toEqual([["auth", "status"]]);
}, 60_000);
