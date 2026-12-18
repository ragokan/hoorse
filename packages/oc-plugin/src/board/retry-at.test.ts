import { afterEach, beforeEach, expect, test } from "bun:test";
import { fakeGhHarness } from "./fixtures";
import { graphql, retryAtOf } from "./gql";
import { GRAPHQL_URL_ENV } from "./gql";

const harness = fakeGhHarness();
const servers: { stop(force?: boolean): unknown }[] = [];
beforeEach(async () => {
  // gh prints a token; GitHub itself is replaced by each test's server.
  await harness.install({});
});
afterEach(async () => {
  for (const server of servers.splice(0)) await server.stop(true);
  await harness.cleanup();
});

/** A GitHub that answers every call with `response`. */
function github(response: () => Response) {
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => response() });
  servers.push(server);
  process.env[GRAPHQL_URL_ENV] = new URL("/graphql", server.url).href;
}
const json = (body: unknown, status: number, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers });

const QUERY = "query BoardMine { viewer { login } }";
const RESET = Math.floor(Date.now() / 1000) + 20 * 60;

test("a primary rate limit (403, none left) names the reset in the headers", async () => {
  github(() =>
    json({ message: "API rate limit exceeded for user ID 1." }, 403, {
      "x-ratelimit-remaining": "0",
      "x-ratelimit-reset": String(RESET),
    }),
  );
  const result = await graphql(QUERY);
  expect(result).toMatchObject({ ok: false, reason: "failed" });
  if (result.ok) throw new Error("unreachable");
  expect(result.message).toContain("rate limit");
  expect(retryAtOf(result)).toBe(RESET * 1000);
});

test("a secondary limit (429, retry-after) retries that many seconds from now", async () => {
  github(() =>
    json({ message: "You have exceeded a secondary rate limit." }, 429, { "retry-after": "120" }),
  );
  const before = Date.now();
  const result = await graphql(QUERY);
  const after = Date.now();
  if (result.ok) throw new Error("unreachable");
  const at = retryAtOf(result)!;
  expect(at).toBeGreaterThanOrEqual(before + 120_000);
  expect(at).toBeLessThanOrEqual(after + 120_000);
});

test("a 403 with retry-after is a secondary limit even with calls left", async () => {
  github(() =>
    json({ message: "abuse detection" }, 403, {
      "retry-after": "60",
      "x-ratelimit-remaining": "4000",
    }),
  );
  const result = await graphql(QUERY);
  if (result.ok) throw new Error("unreachable");
  expect(retryAtOf(result)).toBeGreaterThan(Date.now() + 50_000);
});

test("GraphQL's RATE_LIMITED answer (200, no data) is a failure that names the reset", async () => {
  github(() =>
    json(
      {
        data: null,
        errors: [{ type: "RATE_LIMITED", message: "API rate limit exceeded for user ID 1." }],
      },
      200,
      { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(RESET) },
    ),
  );
  const result = await graphql(QUERY);
  expect(result).toMatchObject({ ok: false, reason: "failed" });
  if (result.ok) throw new Error("unreachable");
  expect(result.message).toContain("rate limit");
  expect(retryAtOf(result)).toBe(RESET * 1000);
});

test("RATE_LIMITED without headers is still a failure, with no time", async () => {
  github(() => json({ data: null, errors: [{ type: "RATE_LIMITED", message: "slow down" }] }, 200));
  const result = await graphql(QUERY);
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error("unreachable");
  expect(retryAtOf(result)).toBeUndefined();
});

test("a 403 that is not a rate limit, a 502 and a 403 with calls left have no time", async () => {
  for (const [status, headers] of [
    [403, {}],
    [403, { "x-ratelimit-remaining": "4999", "x-ratelimit-reset": String(RESET) }],
    [502, {}],
  ] as const) {
    github(() => json({ message: "nope" }, status, headers));
    const result = await graphql(QUERY);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(retryAtOf(result)).toBeUndefined();
  }
});

test("an answer with data and a partial error stays an answer", async () => {
  github(() =>
    json(
      {
        data: { viewer: { login: "octo" } },
        errors: [{ type: "RATE_LIMITED", message: "one alias" }],
      },
      200,
    ),
  );
  const result = await graphql(QUERY);
  expect(result.ok).toBe(true);
});
