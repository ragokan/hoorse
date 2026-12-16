import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pkceChallenge } from "../opencode-plugin/src/google/oauth";
import {
  beginConnect,
  disconnectGoogle,
  finishConnect,
  parsePastedCode,
  statusFor,
} from "./google";
import {
  GoogleAuthError,
  parseClientConfig,
  type GoogleClientConfig,
} from "../opencode-plugin/src/google/oauth";

const scopes = [
  "openid",
  "https://www.googleapis.com/auth/gmail.modify",
  "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/calendar.events.freebusy",
].join(" ");

let root = "";
let googleDir = "";
let base = "";
let server: ReturnType<typeof Bun.serve>;
let tokenRequests: URLSearchParams[] = [];
let revoked: string[] = [];
let serverVariant = "ok";

beforeAll(async () => {
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/token") {
        const body = new URLSearchParams(await request.text());
        tokenRequests.push(body);
        if (serverVariant === "no-refresh") {
          return Response.json({
            access_token: "fixture-access",
            token_type: "Bearer",
            expires_in: 3600,
            scope: scopes,
          });
        }
        return Response.json({
          access_token: "fixture-access",
          token_type: "Bearer",
          expires_in: 3600,
          refresh_token: "fixture-refresh",
          refresh_token_expires_in: 7200,
          scope: scopes,
        });
      }
      if (url.pathname === "/userinfo")
        return Response.json({
          sub: "fixture-sub",
          email: "alex@example.test",
          email_verified: true,
        });
      if (url.pathname === "/revoke") {
        const body = new URLSearchParams(await request.text());
        const token = body.get("token") ?? "";
        if (token === "already-gone")
          return Response.json({ error: "invalid_token" }, { status: 400 });
        revoked.push(token);
        return new Response(null, { status: 200 });
      }
      return new Response("unknown", { status: 404 });
    },
  });
  base = "http://127.0.0.1:" + server.port;
  root = await mkdtemp(join(tmpdir(), "trustme-google-connect-"));
  googleDir = join(root, "google");
  await mkdir(googleDir, { recursive: true, mode: 0o700 });
  const client = {
    clientId: "fixture-client",
    clientSecret: "fixture-secret",
    redirectUri: "http://127.0.0.1:47811/google/callback",
    endpoints: {
      authorize: base + "/authorize",
      token: base + "/token",
      revoke: base + "/revoke",
      userinfo: base + "/userinfo",
    },
  };
  await writeFile(join(googleDir, "client.json"), JSON.stringify(client), { mode: 0o600 });
});

afterAll(async () => {
  await server.stop(true);
  await rm(root, { recursive: true, force: true });
});

async function clientConfig(): Promise<GoogleClientConfig> {
  const raw = JSON.parse(await readFile(join(googleDir, "client.json"), "utf8")) as unknown;
  return parseClientConfig(raw);
}

test("the consent URL asks for offline access with PKCE and the Gmail and Calendar scopes", async () => {
  const config = await clientConfig();
  const begun = beginConnect(config);
  const url = new URL(begun.url);
  expect(url.origin + url.pathname).toBe(base + "/authorize");
  expect(url.searchParams.get("client_id")).toBe("fixture-client");
  expect(url.searchParams.get("redirect_uri")).toBe("http://127.0.0.1:47811/google/callback");
  expect(url.searchParams.get("response_type")).toBe("code");
  expect(url.searchParams.get("access_type")).toBe("offline");
  expect(url.searchParams.get("prompt")).toBe("consent select_account");
  expect(url.searchParams.get("state")).toBe(begun.state);
  expect(url.searchParams.get("code_challenge")).toBe(pkceChallenge(begun.verifier));
  expect(url.searchParams.get("code_challenge_method")).toBe("S256");
  const requested = (url.searchParams.get("scope") ?? "").split(" ");
  expect(requested).toContain("openid");
  expect(requested).toContain("email");
  expect(requested).toContain("https://www.googleapis.com/auth/gmail.modify");
  expect(requested).toContain("https://www.googleapis.com/auth/calendar.events");
});

test("parsePastedCode checks state, surfaces consent errors, and accepts a bare code", () => {
  const state = "fixture-state";
  expect(parsePastedCode("http://127.0.0.1:47811/cb?state=fixture-state&code=abc", state)).toBe(
    "abc",
  );
  expect(parsePastedCode("abc-def_123", state)).toBe("abc-def_123");
  expect(() => parsePastedCode("http://127.0.0.1:47811/cb?state=other&code=abc", state)).toThrow(
    GoogleAuthError,
  );
  try {
    parsePastedCode("http://127.0.0.1:47811/cb?state=fixture-state&error=access_denied", state);
    throw new Error("expected refusal");
  } catch (error) {
    expect(error).toBeInstanceOf(GoogleAuthError);
    expect((error as GoogleAuthError).reason).toBe("consent");
  }
  expect(() => parsePastedCode("   ", state)).toThrow(GoogleAuthError);
  expect(() => parsePastedCode("not a code!", state)).toThrow(GoogleAuthError);
});

test("finishing connect exchanges the code with PKCE and writes the person's token file at 0600", async () => {
  serverVariant = "ok";
  tokenRequests = [];
  const config = await clientConfig();
  const begun = beginConnect(config);
  const redirect =
    "http://127.0.0.1:47811/google/callback?state=" + begun.state + "&code=fixture-code";
  const record = await finishConnect(googleDir, "alex", begun, redirect, { now: 1000 });
  expect(record).toEqual({
    email: "alex@example.test",
    sub: "fixture-sub",
    refreshToken: "fixture-refresh",
    scopes: scopes.split(" "),
    connectedAt: 1000,
    refreshTokenExpiresAt: 1000 + 7200 * 1000,
    redirectUri: "http://127.0.0.1:47811/google/callback",
  });
  expect(tokenRequests).toHaveLength(1);
  expect(tokenRequests[0]?.get("grant_type")).toBe("authorization_code");
  expect(tokenRequests[0]?.get("code")).toBe("fixture-code");
  expect(tokenRequests[0]?.get("code_verifier")).toBe(begun.verifier);
  expect(tokenRequests[0]?.get("client_id")).toBe("fixture-client");
  expect(tokenRequests[0]?.get("client_secret")).toBe("fixture-secret");
  const saved = JSON.parse(await readFile(join(googleDir, "tokens", "alex.json"), "utf8"));
  expect(saved).toEqual(record);
  expect((await stat(join(googleDir, "tokens", "alex.json"))).mode & 0o777).toBe(0o600);
  expect((await stat(join(googleDir, "tokens"))).mode & 0o777).toBe(0o700);
});

test("a grant without a refresh token is refused as consent", async () => {
  serverVariant = "no-refresh";
  const config = await clientConfig();
  const begun = beginConnect(config);
  await expect(finishConnect(googleDir, "sam", begun, "bare-code", {})).rejects.toMatchObject({
    reason: "consent",
  });
  serverVariant = "ok";
});

test("status lists connections without secrets, and disconnect revokes then removes the token", async () => {
  expect((await statusFor(googleDir, "alex"))[0]?.record?.email).toBe("alex@example.test");
  const all = await statusFor(googleDir);
  expect(all.map((row) => row.personId)).toContain("alex");
  revoked = [];
  expect(await disconnectGoogle(googleDir, "alex")).toBe("revoked");
  expect(revoked).toEqual(["fixture-refresh"]);
  expect(await disconnectGoogle(googleDir, "alex")).toBe("not_connected");
  expect((await statusFor(googleDir, "alex"))[0]?.record).toBeUndefined();
  await expect(disconnectGoogle(googleDir, "../alex")).rejects.toMatchObject({ reason: "config" });
});
