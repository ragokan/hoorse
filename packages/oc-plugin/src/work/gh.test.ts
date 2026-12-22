import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ghStatus, resolveRef, runGh } from "./gh.js";
import { installFakeGh } from "./fake-gh.js";

const statusKey = Symbol.for("opencode-improved.work.gh-status.v1");
const savedPath = process.env.PATH;
let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "work-gh-"));
  delete (globalThis as Record<symbol, unknown>)[statusKey];
});

afterEach(async () => {
  process.env.PATH = savedPath;
  delete (globalThis as Record<symbol, unknown>)[statusKey];
  await rm(dir, { recursive: true, force: true });
});

function useFake(script: Parameters<typeof installFakeGh>[1]) {
  const fake = installFakeGh(dir, script);
  process.env.PATH = fake.env.PATH;
  return fake;
}

test("runGh's env reaches the child over its fixed variables and nothing else", async () => {
  // A gh that prints a hash of GH_TOKEN, never the token, and the pager it was told to use.
  const script = join(dir, "env-gh.mjs");
  await Bun.write(
    script,
    'import { createHash } from "node:crypto";\nconsole.log(createHash("sha256").update(process.env.GH_TOKEN ?? "").digest("hex"), process.env.GH_PAGER);\n',
  );
  const bin = join(dir, "bin");
  await mkdir(bin, { recursive: true });
  await Bun.write(join(bin, "gh"), `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
  await chmod(join(bin, "gh"), 0o755);
  process.env.PATH = `${bin}:${savedPath}`;
  const sha = (value: string) => new Bun.CryptoHasher("sha256").update(value).digest("hex");
  const saved = process.env.GH_TOKEN;
  delete process.env.GH_TOKEN;
  try {
    const bare = await runGh(["api", "user"]);
    expect(bare).toEqual({ ok: true, value: `${sha("")} cat\n` });
    const given = await runGh(["api", "user"], { env: { GH_TOKEN: "ghp_fake_board_token" } });
    expect(given).toEqual({ ok: true, value: `${sha("ghp_fake_board_token")} cat\n` });
    // Over the fixed variables, and for that child only.
    const over = await runGh(["api", "user"], { env: { GH_PAGER: "less" } });
    expect(over).toEqual({ ok: true, value: `${sha("")} less\n` });
    expect(process.env.GH_TOKEN).toBeUndefined();
  } finally {
    if (saved !== undefined) process.env.GH_TOKEN = saved;
  }
});

test("runGh keeps the body gh printed before a non-zero exit, and only then", async () => {
  const body = JSON.stringify({
    data: { repository: { r0: null } },
    errors: [{ message: "nope" }],
  });
  useFake({
    "api graphql": {
      stdout: body,
      stderr: "gh: Could not resolve to an issue or pull request with the number 9.\n",
      code: 1,
    },
  });
  expect(await runGh(["api", "graphql"])).toEqual({
    ok: false,
    reason: "not-found",
    message: "That GitHub issue or pull request was not found",
    stdout: body,
  });
  useFake({ "api graphql": { stdout: body, stderr: "HTTP 502: Bad Gateway\n", code: 1 } });
  expect(await runGh(["api", "graphql"])).toMatchObject({ reason: "failed", stdout: body });
  // No body, no field: a failure reads as it did before.
  useFake({ "api graphql": { stderr: "HTTP 502: Bad Gateway\n", code: 1 } });
  const bare = await runGh(["api", "graphql"]);
  expect(bare).toEqual({ ok: false, reason: "failed", message: "HTTP 502: Bad Gateway" });
  expect("stdout" in bare).toBe(false);
});

test("runGh maps a missing gh binary to missing", async () => {
  process.env.PATH = join(dir, "empty");
  const result = await runGh(["auth", "status"]);
  expect(result).toMatchObject({ ok: false, reason: "missing" });
  if (!result.ok) expect(result.message).toContain("isn't installed");
});

test("runGh maps signed-out and not-found stderr to plain reasons", async () => {
  useFake({
    "auth status": { stderr: "You are not logged in to github.com. Run gh auth login\n", code: 1 },
  });
  expect(await runGh(["auth", "status"])).toMatchObject({ ok: false, reason: "signed-out" });

  useFake({
    "api graphql": {
      stderr: "GraphQL: Could not resolve to an issue or pull request with the number 9.\n",
      code: 1,
    },
  });
  expect(await runGh(["api", "graphql"])).toMatchObject({ ok: false, reason: "not-found" });

  useFake({ "api graphql": { stderr: "HTTP 404: Not Found\n", code: 1 } });
  expect(await runGh(["api", "graphql"])).toMatchObject({ ok: false, reason: "not-found" });

  useFake({ "api graphql": { stderr: "HTTP 500: boom\n", code: 1 } });
  expect(await runGh(["api", "graphql"])).toMatchObject({
    ok: false,
    reason: "failed",
    message: "HTTP 500: boom",
  });
});

test("runGh times out instead of hanging", async () => {
  useFake({ "auth status": { stdout: "late", delayMs: 2_000 } });
  const started = Date.now();
  const result = await runGh(["auth", "status"], { timeoutMs: 80 });
  expect(result).toMatchObject({ ok: false, reason: "failed" });
  if (!result.ok) expect(result.message).toContain("timed out");
  expect(Date.now() - started).toBeLessThan(1_500);
});

test("ghStatus reports ok, signed-out and missing and caches for 60 seconds", async () => {
  useFake({ "auth status": { stdout: "Logged in to github.com\n" } });
  expect(await ghStatus()).toBe("ok");

  delete (globalThis as Record<symbol, unknown>)[statusKey];
  useFake({
    "auth status": { stderr: "You are not logged in to github.com. Run gh auth login\n", code: 1 },
  });
  expect(await ghStatus()).toBe("signed-out");

  delete (globalThis as Record<symbol, unknown>)[statusKey];
  process.env.PATH = join(dir, "empty");
  expect(await ghStatus()).toBe("missing");

  // Cached: a now-working gh is not consulted until the TTL expires.
  const fake = useFake({ "auth status": { stdout: "Logged in\n" } });
  expect(await ghStatus()).toBe("missing");
  expect(fake.calls()).toEqual([]);
});

function graphqlResponse(node: unknown, nameWithOwner = "Owner/Repo") {
  return JSON.stringify({
    data: { repository: { nameWithOwner, issueOrPullRequest: node } },
  });
}

test("resolveRef maps an issue and a pull request with the canonical name", async () => {
  useFake({
    "api graphql": {
      stdout: graphqlResponse({
        __typename: "PullRequest",
        title: "Add the card",
        url: "https://github.com/Owner/Repo/pull/12",
        state: "OPEN",
        isDraft: true,
        merged: false,
      }),
    },
  });
  expect(await resolveRef({ repo: "owner/repo", number: 12 })).toEqual({
    ok: true,
    value: {
      ref: "Owner/Repo#12",
      kind: "pr",
      title: "Add the card",
      url: "https://github.com/Owner/Repo/pull/12",
      state: "draft",
    },
  });

  useFake({
    "api graphql": {
      stdout: graphqlResponse(
        {
          __typename: "Issue",
          title: "A bug",
          url: "https://github.com/Owner/Repo/issues/3",
          state: "CLOSED",
        },
        "Owner/Repo",
      ),
    },
  });
  expect(await resolveRef({ repo: "Owner/Repo", number: 3 })).toMatchObject({
    ok: true,
    value: { ref: "Owner/Repo#3", kind: "issue", state: "closed", title: "A bug" },
  });

  useFake({
    "api graphql": {
      stdout: graphqlResponse({
        __typename: "PullRequest",
        title: "Merged one",
        url: "https://github.com/Owner/Repo/pull/4",
        state: "MERGED",
        isDraft: false,
        merged: true,
      }),
    },
  });
  expect(await resolveRef({ repo: "Owner/Repo", number: 4 })).toMatchObject({
    ok: true,
    value: { state: "merged", kind: "pr" },
  });
});

test("a closed draft pull request is closed, not a draft", async () => {
  useFake({
    "api graphql": {
      stdout: graphqlResponse({
        __typename: "PullRequest",
        title: "Abandoned",
        url: "https://github.com/Owner/Repo/pull/5",
        state: "CLOSED",
        isDraft: true,
        merged: false,
      }),
    },
  });
  expect(await resolveRef({ repo: "Owner/Repo", number: 5 })).toMatchObject({
    ok: true,
    value: { state: "closed" },
  });
});

// 7.6: a stale login elsewhere, an old gh and a network error are not a sign-out.
const HOST = "auth status --hostname github.com";
const INVALID =
  "github.com\n  X Failed to log in to github.com account me (keyring)\n  - The token in keyring is invalid.\n  - To re-authenticate, run: gh auth login -h github.com\n";

function forget() {
  delete (globalThis as Record<symbol, unknown>)[statusKey];
}

test("ghStatus asks about the active login on the host in use only", async () => {
  const savedHost = process.env.GH_HOST;
  delete process.env.GH_HOST;
  try {
    let fake = useFake({
      [`${HOST} --active`]: { stdout: "Logged in\n" },
      "auth status": { stderr: INVALID, code: 1 },
    });
    expect(await ghStatus()).toBe("ok");
    expect(fake.calls()).toEqual([["auth", "status", "--hostname", "github.com", "--active"]]);
    forget();
    process.env.GH_HOST = "ghe.example.com";
    fake = useFake({ "auth status": { stdout: "Logged in\n" } });
    expect(await ghStatus()).toBe("ok");
    expect(fake.calls()[0]).toContain("ghe.example.com");
  } finally {
    if (savedHost === undefined) delete process.env.GH_HOST;
    else process.env.GH_HOST = savedHost;
  }
});

test("ghStatus falls back to a call without --active for a gh older than 2.57", async () => {
  const fake = useFake({
    [`${HOST} --active`]: { stderr: "unknown flag: --active\n\nUsage: gh auth status\n", code: 1 },
    [HOST]: { stdout: "Logged in\n" },
  });
  expect(await ghStatus()).toBe("ok");
  expect(fake.calls()).toHaveLength(2);
  forget();
  useFake({
    [`${HOST} --active`]: { stderr: "unknown flag: --active\n", code: 1 },
    [HOST]: { stderr: "You are not logged into any accounts on github.com\n", code: 1 },
  });
  expect(await ghStatus()).toBe("signed-out");
});

test("ghStatus does not read a connection error as signed out", async () => {
  // gh calls a token invalid whenever its check of it fails, a network error included.
  let fake = useFake({
    "auth status": { stderr: INVALID, code: 1 },
    "api --hostname github.com rate_limit": {
      stderr: "error connecting to api.github.com\ncheck your internet connection\n",
      code: 1,
    },
  });
  expect(await ghStatus()).toBe("ok");
  forget();
  fake = useFake({
    "auth status": { stderr: INVALID, code: 1 },
    "api --hostname github.com rate_limit": { stderr: "gh: Bad credentials (HTTP 401)\n", code: 1 },
  });
  expect(await ghStatus()).toBe("signed-out");
  expect(fake.calls()).toHaveLength(2);
  forget();
  // No login at all needs no second look.
  fake = useFake({
    "auth status": {
      stderr: "You are not logged into any GitHub hosts. To log in, run: gh auth login\n",
      code: 1,
    },
  });
  expect(await ghStatus()).toBe("signed-out");
  expect(fake.calls()).toHaveLength(1);
});

test("resolveRef passes owner and name as raw strings and only number coerced", async () => {
  const fake = useFake({
    "api graphql": {
      stdout: JSON.stringify({
        data: {
          repository: {
            nameWithOwner: "12345/67890",
            issueOrPullRequest: {
              __typename: "Issue",
              title: "Numeric repo",
              url: "https://github.com/12345/67890/issues/7",
              state: "OPEN",
            },
          },
        },
      }),
    },
  });
  expect(await resolveRef({ repo: "12345/67890", number: 7 })).toMatchObject({
    ok: true,
    value: { ref: "12345/67890#7", kind: "issue", title: "Numeric repo" },
  });
  const call = fake.calls().find((entry) => entry[0] === "api" && entry[1] === "graphql");
  expect(call).toBeDefined();
  expect(call!.slice(2, 4)).toEqual(["-f", expect.stringContaining("query=")]);
  expect(call).toContain("owner=12345");
  expect(call).toContain("name=67890");
  expect(call).toContain("number=7");
  const owners = call!.flatMap((arg, index) => (arg === "owner=12345" ? [call![index - 1]] : []));
  const names = call!.flatMap((arg, index) => (arg === "name=67890" ? [call![index - 1]] : []));
  const numbers = call!.flatMap((arg, index) => (arg === "number=7" ? [call![index - 1]] : []));
  expect(owners).toEqual(["-f"]);
  expect(names).toEqual(["-f"]);
  expect(numbers).toEqual(["-F"]);
});

test("resolveRef maps GraphQL not-found errors and unreadable output", async () => {
  useFake({
    "api graphql": {
      stdout: JSON.stringify({
        errors: [
          { message: "Could not resolve to an Issue or PullRequest with the number of 99." },
        ],
      }),
    },
  });
  expect(await resolveRef({ repo: "Owner/Repo", number: 99 })).toMatchObject({
    ok: false,
    reason: "not-found",
  });

  useFake({ "api graphql": { stdout: JSON.stringify({ data: { repository: null } }) } });
  expect(await resolveRef({ repo: "Owner/Repo", number: 99 })).toMatchObject({
    ok: false,
    reason: "not-found",
  });

  useFake({ "api graphql": { stdout: "not json" } });
  expect(await resolveRef({ repo: "Owner/Repo", number: 1 })).toMatchObject({
    ok: false,
    reason: "failed",
  });
});
