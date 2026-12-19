import { afterEach, beforeEach, expect, test } from "bun:test";
import { fakePool } from "cc-proxy/testing";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { externalPool, ExternalPoolError } from "./external";

let root: string;
let servers: { stop(close?: boolean): unknown }[] = [];
let cleanups: (() => void | Promise<void>)[] = [];
const token = (value: string) => writeFileSync(join(root, "secrets/api-token"), value + "\n");

beforeEach(() => {
  // Under `bun run test` TMPDIR is inside OPENCODE_TEST_HOME, which is where cc-proxy wants a root; the gate sets neither.
  root = mkdtempSync(join(tmpdir(), "oi-external-pool-"));
  mkdirSync(join(root, "secrets"), { mode: 0o700 });
  token("secret");
});
afterEach(async () => {
  for (const server of servers) await server.stop(true);
  for (const cleanup of cleanups) await cleanup();
  servers = [];
  cleanups = [];
  rmSync(root, { recursive: true, force: true });
});

/** A pool host's control API as far as the reads go; `answer` decides each reply. */
function host(answer: (request: Request, path: string) => Response | undefined) {
  const seen: { method: string; path: string; authorization: string | null }[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      const path = url.pathname.replace(/^\/cc\/v1/, "") + url.search;
      seen.push({
        method: request.method,
        path,
        authorization: request.headers.get("authorization"),
      });
      return answer(request, path) ?? new Response("{}", { status: 404 });
    },
  });
  servers.push(server);
  return { url: `http://127.0.0.1:${server.port}`, seen };
}
const tokenPath = () => join(root, "secrets/api-token");
const json = (value: unknown, status = 200) => Response.json(value, { status });
const quota = { at: "now", accounts: [{ id: "a" }], pool: { accounts: 1 } };

test("quota is what the last refresh read, and there is none before it", async () => {
  const pool = host((_, path) => (path === "/quota" ? json(quota) : undefined));
  const external = externalPool({ url: pool.url, tokenPath: tokenPath() });
  expect(() => external.quota()).toThrow("has not been read");
  await external.refresh!();
  expect<typeof quota>(external.quota()).toEqual(quota);
  expect(pool.seen).toEqual([{ method: "GET", path: "/quota", authorization: "Bearer secret" }]);
});

test("a refresh that the host cannot answer fails and keeps the last quota", async () => {
  let up = true;
  const pool = host((_, path) => {
    if (path !== "/quota") return undefined;
    return up ? json(quota) : json({}, 503);
  });
  const external = externalPool({ url: pool.url, tokenPath: tokenPath() });
  await external.refresh!();
  up = false;
  await expect(external.refresh!()).rejects.toMatchObject({ status: 503 });
  expect<typeof quota>(external.quota()).toEqual(quota);
  await servers[0].stop(true);
  await expect(external.refresh!()).rejects.toBeDefined();
  expect<typeof quota>(external.quota()).toEqual(quota);
});

test("a reply that is not a quota is a failed read, not a quota", async () => {
  const pool = host((_, path) => (path === "/quota" ? json({ nope: 1 }) : undefined));
  const external = externalPool({ url: pool.url, tokenPath: tokenPath() });
  await expect(external.refresh!()).rejects.toBeInstanceOf(ExternalPoolError);
  expect(() => external.quota()).toThrow();
});

test("a rejected token is read again from the file on the next request", async () => {
  const pool = host((request, path) => {
    if (path !== "/quota") return undefined;
    return request.headers.get("authorization") === "Bearer second" ? json(quota) : json({}, 401);
  });
  const external = externalPool({ url: pool.url, tokenPath: tokenPath() });
  await expect(external.refresh!()).rejects.toMatchObject({ status: 401 });
  token("second");
  await external.refresh!();
  expect(pool.seen.map((r) => r.authorization)).toEqual(["Bearer secret", "Bearer second"]);
});

test("a missing or empty token file is a failed read", async () => {
  const pool = host(() => json(quota));
  const external = externalPool({ url: pool.url, tokenPath: tokenPath() });
  token("");
  await expect(external.refresh!()).rejects.toThrow("Missing cc-proxy API token");
  rmSync(tokenPath());
  await expect(external.refresh!()).rejects.toBeDefined();
  expect(pool.seen).toEqual([]);
});

test("a check posts the account, escaped, and says when Claude Code failed to sign in", async () => {
  const pool = host((request, path) =>
    request.method === "POST" && path.startsWith("/accounts/")
      ? json({ accountId: "a/1" })
      : undefined,
  );
  const external = externalPool({ url: pool.url, tokenPath: tokenPath() });
  const result: { accountId: string } = await external.check("a/1");
  expect(result).toEqual({ accountId: "a/1" });
  await external.check("a/1", { claudeAuthError: true });
  await external.check("a/1", { claudeAuthError: false });
  expect(pool.seen.map((r) => [r.method, r.path])).toEqual([
    ["POST", "/accounts/a%2F1/check"],
    ["POST", "/accounts/a%2F1/check?claudeAuthError=true"],
    ["POST", "/accounts/a%2F1/check"],
  ]);
  await servers[0].stop(true);
  await expect(external.check("a")).rejects.toBeDefined();
});

test("a session's launched account and an account's failed login are the host's answers, and no verdict when it has none", async () => {
  let up = true;
  const pool = host((_, path) => {
    if (!up) return json({}, 500);
    if (path === "/launches/s%201") return json({ accountId: "a" });
    if (path === "/launches/none") return json({}, 404);
    if (path === "/accounts/a/auth") return json({ failed: true });
    if (path === "/accounts/b/auth") return json({ failed: false });
    return undefined;
  });
  const external = externalPool({ url: pool.url, tokenPath: tokenPath() });
  expect(await external.launchedAccount("s 1")).toBe("a");
  expect(await external.launchedAccount("none")).toBeNull();
  expect(await external.auth.failed("a")).toBe(true);
  expect(await external.auth.failed("b")).toBe(false);
  expect(await external.auth.failed("unknown")).toBe(false);
  up = false;
  expect(await external.launchedAccount("s 1")).toBeNull();
  expect(await external.auth.failed("a")).toBe(false);
  await servers[0].stop(true);
  expect(await external.launchedAccount("s 1")).toBeNull();
  expect(await external.auth.failed("a")).toBe(false);
});

test("a real pool host answers each read the plugin makes", async () => {
  const pool = fakePool({ accounts: 2 });
  cleanups.push(() => pool.cleanup());
  const app = await pool.app();
  const external = externalPool({
    url: `http://127.0.0.1:${app.port}`,
    tokenPath: pool.paths.apiToken,
  });
  await external.refresh!();
  expect(external.quota().accounts.map((a) => a.id)).toEqual(["a", "b"]);
  expect(external.quota().pool.accounts).toBe(2);
  const checked = await external.check("a");
  expect(checked.accountId).toBe("a");
  expect(await external.launchedAccount("session-1")).toBeNull();
  const launch = await app.pool.launch({
    sessionId: "session-1",
    parentId: null,
    forkOf: null,
    utility: false,
    deadlineMs: 5000,
  });
  expect("accountId" in launch).toBe(true);
  if (!("accountId" in launch)) throw new Error("Missing account ID");
  expect(await external.launchedAccount("session-1")).toBe(launch.accountId);
  expect(await external.auth.failed("a")).toBe(false);
  await expect(external.check("nobody")).rejects.toMatchObject({ status: 404 });
});

test("a real pool host's connection asks a subscriber to read again, and stopping ends the stream", async () => {
  const pool = fakePool({ accounts: 1 });
  cleanups.push(() => pool.cleanup());
  const app = await pool.app();
  const external = externalPool({
    url: `http://127.0.0.1:${app.port}`,
    tokenPath: pool.paths.apiToken,
  });
  const events: { type: string }[] = [];
  const stop = external.subscribe((event) => events.push(event));
  cleanups.push(stop);
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline && events.length === 0) await Bun.sleep(10);
  expect(events[0].type).toBe("quota");
  stop();
  cleanups.pop();
  const after = events.length;
  await Bun.sleep(50);
  expect(events.length).toBe(after);
});
