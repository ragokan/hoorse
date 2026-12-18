// Trustme's Settings model: the daemon's replies parse to what the screens show, a provider key never comes back, and
// the Trustme settings list is the one the navigation shows. Invented people only.
import { platform } from "nsh";
import { expect, test } from "nsh/test";
import type { OpenCodeApi } from "../../../core";
import { formatAgo, lastTestLine, PROVIDER_COPY, providerCopy } from "../format";
import { TRUSTME_DEVICE_PAGES, trustmeSettingsNav } from "../nav";
import { connectGoogle, readArchivedAgents, readProviders, restoreAgent, saveProviderKey, testProvider } from "../rpc";
import { parseArchivedAgent, parseGoogleView, parseProviderView } from "../types";

const SECRET = "test-only-provider-key";

/** A fake plugin RPC tunnel: answers each method with its payload and records what it was asked. */
function fakeApi(payloads: Record<string, unknown>) {
  const calls: { method: string; input: unknown }[] = [];
  const api = {
    rpc: async (method: string, input: unknown) => {
      calls.push({ method, input });
      return { payload: payloads[method] };
    },
  } as unknown as OpenCodeApi;
  return { api, calls };
}

test("a provider row keeps its id, flags and last test, and drops any key the daemon sends", () => {
  const row = parseProviderView({ id: "google", configured: true, apiKey: SECRET, lastTest: { ok: false, at: 5, error: "Unauthorized", token: SECRET } });
  expect(row).toEqual({ id: "google", configured: true, needsKey: true, costsMoney: false, lastTest: { ok: false, at: 5, error: "Unauthorized" } });
  expect(JSON.stringify(row)).not.toContain(SECRET);
  expect(parseProviderView({ configured: true })).toBeUndefined();
});

test("saving a key sends it once, to the save request, and the provider that comes back has no key", async () => {
  const { api, calls } = fakeApi({ "trustme.provider.update": { provider: { id: "google", configured: true, costsMoney: false, apiKey: SECRET } } });
  const provider = await saveProviderKey(api, "google", SECRET);
  expect(provider).toEqual({ id: "google", configured: true, needsKey: true, costsMoney: false });
  expect(JSON.stringify(provider)).not.toContain(SECRET);
  expect(calls).toEqual([{ method: "trustme.provider.update", input: { id: "google", apiKey: SECRET } }]);
});

test("the provider list never carries a key, whatever the daemon sends", async () => {
  const { api } = fakeApi({
    "trustme.providers.list": {
      providers: [{ id: "aigateway", configured: false, costsMoney: true, key: SECRET }, { id: "google", configured: true, apiKey: SECRET }, { nope: true }],
    },
  });
  const rows = await readProviders(api);
  expect(rows.map((row) => row.id)).toEqual(["aigateway", "google"]);
  // Only a daemon that says a provider needs no key gets a row without one; an older daemon's rows all ask for a key.
  expect(rows.map((row) => row.needsKey)).toEqual([true, true]);
  const keyless = await readProviders(fakeApi({ "trustme.providers.list": { providers: [{ id: "aigateway", configured: true, needsKey: false }] } }).api);
  expect(keyless.map((row) => [row.id, row.configured, row.needsKey])).toEqual([["aigateway", true, false]]);
  expect(JSON.stringify(rows)).not.toContain(SECRET);
});

test("a provider test reports what the daemon said, without the key", async () => {
  const { api, calls } = fakeApi({ "trustme.provider.test": { ok: false, error: "Not found", key: SECRET } });
  expect(await testProvider(api, "aigateway")).toEqual({ ok: false, error: "Not found" });
  expect(calls).toEqual([{ method: "trustme.provider.test", input: { id: "aigateway" } }]);
});

test("the Google account parses to the person's services and the agents that use it, without tokens", () => {
  const view = parseGoogleView({
    connection: { email: "alex@example.test", services: ["gmail", "sms"], connectedAt: 1000, status: "needs_reconnect", refreshToken: SECRET },
    usedBy: [{ directory: "/fixtures/agents/mail", name: "Inbox Helper", gmail: true, calendar: false, accessToken: SECRET }],
  });
  expect(view).toEqual({
    connection: { email: "alex@example.test", services: ["gmail"], connectedAt: 1000, status: "needs_reconnect" },
    usedBy: [{ directory: "/fixtures/agents/mail", name: "Inbox Helper", gmail: true, calendar: false }],
  });
  expect(JSON.stringify(view)).not.toContain(SECRET);
  expect(parseGoogleView({})).toEqual({ connection: null, usedBy: [] });
});

test("Google's consent address must be https; the daemon answers it", async () => {
  const good = fakeApi({ "trustme.google.connect": { url: "https://accounts.example.test/consent" } });
  expect(await connectGoogle(good.api)).toBe("https://accounts.example.test/consent");
  const bad = fakeApi({ "trustme.google.connect": { url: "javascript:alert(1)" } });
  let message = "";
  try {
    await connectGoogle(bad.api);
  } catch (error) {
    message = String(error);
  }
  expect(message).toContain("sign-in address");
});

test("an archived agent parses with its own fields; a row without a folder is dropped", () => {
  expect(parseArchivedAgent({ directory: "/fixtures/agents/tax", name: "Tax Prep 2025", icon: { color: "olive", override: 5 }, archivedAt: 9 })).toEqual({
    directory: "/fixtures/agents/tax",
    name: "Tax Prep 2025",
    icon: { color: "olive" },
    archivedAt: 9,
  });
  expect(parseArchivedAgent({ name: "Nameless" })).toBeUndefined();
});

test("the archived list is the daemon's answer for the caller, and restore sends archived: false", async () => {
  const dir = "/fixtures/agents/tax";
  const { api, calls } = fakeApi({ "trustme.agents.archived": { agents: [{ directory: dir, name: "Tax Prep 2025", archivedAt: 9 }] } });
  expect((await readArchivedAgents(api)).map((agent) => agent.directory)).toEqual([dir]);
  await restoreAgent(api, dir);
  expect(calls.at(-1)).toEqual({ method: "trustme.agent.archive", input: { directory: dir, archived: false } });
});

test("Trustme's settings list: Profile first, Saved hosts only on native, no Host group", () => {
  expect(trustmeSettingsNav.hostGroup).toBe(false);
  const expected = platform.os === "web" ? TRUSTME_DEVICE_PAGES.filter((id) => id !== "hosts") : TRUSTME_DEVICE_PAGES;
  expect(trustmeSettingsNav.devicePages()).toEqual(expected);
  expect(TRUSTME_DEVICE_PAGES.slice(0, 5)).toEqual(["profile", "appearance", "providers", "notifications", "archived"]);
});

test("provider copy and the last test's line read in plain words", () => {
  expect(providerCopy("google").title).toBe("Gemini AI");
  // Images go through the host's model gateway; no copy names the Azure route that was removed.
  // The AI Gateway, whatever runs it on the host; what it does leads its description.
  expect(providerCopy("aigateway").title).toBe("AI Gateway");
  expect(providerCopy("aigateway").purpose).toMatch(/^Image generation: /);
  expect(JSON.stringify(PROVIDER_COPY)).not.toMatch(/azure/i);
  expect(providerCopy("some-new-one").title).toBe("some-new-one");
  expect(lastTestLine(undefined)).toBe("Not tested yet.");
  const now = Date.UTC(2026, 11, 16, 12);
  expect(lastTestLine({ ok: true, at: now - 3 * 3_600_000 }, now)).toBe("Last test passed 3 hours ago.");
  expect(lastTestLine({ ok: false, at: now - 60_000, error: "No quota" }, now)).toBe("Last test failed 1 minute ago: No quota");
  expect(formatAgo(now - 86_400_000, now)).toBe("yesterday");
});