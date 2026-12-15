// Logic tests of the hosts package: direct connection rules and failure copy, the probe and upsert (over
// core's HostRegistry.probeAndUpsert), names and appearance kept by the registry.
//   nsh test src/features/hosts/hosts-logic.test.ts
import { describe, expect, test } from "nsh/test";
import { Storage } from "nsh";
import { createCore, resolveHostBadgeDisplay } from "../../core";
import { createFixtureCore } from "../../core/fixtures";
import { hostLabel } from "./model";
import { formatHostAddress, renameHost } from "./pages";
import { addBackupRoute, backupRouteIssues, type BackupRouteDraft } from "./routes";
import {
  buildConnectionFailureCopy,
  buildDirectConnectionUri,
  describeConnectionFailure,
  directConnectionIssues,
  draftFromConnectionUri,
  HostProbeError,
  HostSaveError,
  normalizeDirectConnectionHost,
  prepareDirectConnection,
  probeAndUpsertDirectConnection,
  visibleDirectConnectionIssues,
} from "./probe";

const draft = (host: string, port = "3737", extra: { useTls?: boolean; password?: string } = {}) => ({
  host,
  port,
  useTls: extra.useTls ?? false,
  password: extra.password ?? "",
});

describe("direct connection form", () => {
  test("pasted addresses reduce to a host and a port", () => {
    expect(normalizeDirectConnectionHost(" box.local ")).toEqual({ host: "box.local", port: null, isIpv6: false });
    expect(normalizeDirectConnectionHost("box.local:7400")).toEqual({ host: "box.local", port: "7400", isIpv6: false });
    expect(normalizeDirectConnectionHost("ws://box.local:7400/ws?x=1")).toEqual({ host: "box.local", port: "7400", isIpv6: false });
    expect(normalizeDirectConnectionHost("[::1]:3737")).toEqual({ host: "::1", port: "3737", isIpv6: true });
    expect(normalizeDirectConnectionHost("fe80::1")).toEqual({ host: "fe80::1", port: null, isIpv6: true });
  });

  test("host and port issues; shown once edited or tried", () => {
    expect(directConnectionIssues({ advanced: false, draft: draft(""), uri: "" })).toEqual({ host: "Host is required" });
    expect(directConnectionIssues({ advanced: false, draft: draft("box", "0"), uri: "" })).toEqual({ port: "Port must be between 1 and 65535" });
    expect(directConnectionIssues({ advanced: false, draft: draft("box", "abc"), uri: "" }).port).toBe("Port must be between 1 and 65535");
    expect(directConnectionIssues({ advanced: false, draft: draft("box:80", "abc"), uri: "" })).toEqual({});
    expect(directConnectionIssues({ advanced: true, draft: draft(""), uri: "nonsense" }).uri).toBeDefined();
    const issues = { host: "Host is required", port: "Port must be between 1 and 65535" };
    expect(visibleDirectConnectionIssues({ issues, touched: {}, attempted: false })).toEqual({});
    expect(visibleDirectConnectionIssues({ issues, touched: { port: true }, attempted: false })).toEqual({ port: issues.port });
    expect(visibleDirectConnectionIssues({ issues, touched: {}, attempted: true })).toEqual(issues);
  });

  test("a full connection URI in the Host field is refused, not silently stripped", () => {
    const uriDraft = draft("tcp://box.local:3737?ssl=true&password=pw");
    expect(directConnectionIssues({ advanced: false, draft: uriDraft, uri: "" })).toEqual({
      host: "Host is an address, not a connection URI. Paste the URI into Advanced \u2192 URI.",
    });
    expect(() => buildDirectConnectionUri(uriDraft)).toThrow("Host is an address, not a connection URI.");
    // A bare host:port still reduces as before.
    expect(directConnectionIssues({ advanced: false, draft: draft("box.local:7400"), uri: "" })).toEqual({});
  });

  test("the connection URI round-trips the form", () => {
    const uri = buildDirectConnectionUri(draft("box.local", "7400", { useTls: true, password: "pw" }));
    expect(uri.startsWith("tcp://")).toBe(true);
    expect(draftFromConnectionUri(uri)).toEqual(draft("box.local", "7400", { useTls: true, password: "pw" }));
    const prepared = prepareDirectConnection(draft("[::1]", "3737"));
    expect(prepared.endpoint).toBe("[::1]:3737");
    expect(prepared.useTls).toBe(false);
  });
});

describe("failure copy", () => {
  const uri = "tcp://box.local:3737";
  test("each failure reads as the source writes it", () => {
    expect(buildConnectionFailureCopy(uri, new Error("timed out after 4000ms")).detail).toBe(
      "Connection timed out. Check the host/port and your network.",
    );
    expect(buildConnectionFailureCopy(uri, new Error("getaddrinfo ENOTFOUND box.local")).detail).toBe(
      "Host not found. Check the hostname and try again.",
    );
    expect(buildConnectionFailureCopy(uri, new Error("connect EHOSTUNREACH")).detail).toBe("Host is unreachable. Check your network and firewall.");
    expect(buildConnectionFailureCopy(uri, new Error("certificate has expired")).detail).toContain("TLS error.");
    expect(buildConnectionFailureCopy(uri, new Error("weird")).detail).toBe(
      "Unable to connect. Check the host/port and that the daemon is reachable.",
    );
    expect(buildConnectionFailureCopy(uri, new HostProbeError("transport closed", { reason: "transport closed", lastError: "transport error" })).raw).toBe(
      "transport closed (no additional details provided)",
    );
    // A specific last error is kept beside the generic reason.
    expect(buildConnectionFailureCopy(uri, new HostProbeError("x", { reason: "transport error", lastError: "connect ECONNREFUSED" }))).toEqual({
      title: "We failed to connect to tcp://box.local:3737.",
      detail: "Connection refused. Is the server running at this address?",
      raw: "transport error — connect ECONNREFUSED",
    });
    expect(buildConnectionFailureCopy(uri, new HostProbeError("Hello timed out", { reason: null, lastError: "Hello timed out", helloDelayed: true })).detail).toBe(
      "The daemon may be slowing down repeated password attempts. Try again in a few seconds.",
    );
    expect(buildConnectionFailureCopy(uri, null)).toEqual({
      title: "We failed to connect to tcp://box.local:3737.",
      detail: "Unable to connect. Check the host/port and that the daemon is reachable.",
      raw: null,
    });
  });

  test("an auth failure shows its own message; a save failure only its message", () => {
    const auth = new HostProbeError("Incorrect password", { reason: "Incorrect password", lastError: null, authFailureReason: "incorrect_password" });
    expect(describeConnectionFailure(uri, auth)).toBe("We failed to connect to tcp://box.local:3737.\nIncorrect password");
    expect(describeConnectionFailure(uri, new HostSaveError("Couldn't save the host: disk full"))).toBe("Couldn't save the host: disk full");
  });
});

describe("probe and upsert", () => {
  test("a new daemon becomes a remote named after its hostname, at the probed URL", async () => {
    const core = createCore({ persist: false, autoConnect: false, includeLocal: true });
    await core.registry.ready;
    const result = await probeAndUpsertDirectConnection(core, prepareDirectConnection(draft("box.local", "7400", { password: "pw" })), async (input) => {
      expect(input).toEqual({ url: "ws://box.local:7400/ws", password: "pw", retryAfterDenial: true });
      return { serverId: "srv_box", hostname: "box", version: "0.8.17" };
    });
    expect(result.isNewHost).toBe(true);
    const entry = core.registry.entry(result.hostId);
    expect(entry?.label).toBe("box");
    expect(entry?.url).toBe("ws://box.local:7400/ws");
    expect(entry?.password).toBe("pw");
    core.dispose();
  });

  test("no hostname: the host's name is its serverId (upsertHostInProfiles)", async () => {
    const core = createCore({ persist: false, autoConnect: false, includeLocal: true });
    await core.registry.ready;
    const result = await probeAndUpsertDirectConnection(core, prepareDirectConnection(draft("10.0.0.5")), async () => ({ serverId: "srv_x", hostname: null, version: null }));
    expect(core.registry.entry(result.hostId)?.label).toBe("srv_x");
    core.dispose();
  });

  test("the daemon of a saved host is that host, moved to the new address", async () => {
    const core = createCore({ persist: false, autoConnect: false, includeLocal: true });
    await core.registry.ready;
    const probe = async () => ({ serverId: "srv_box", hostname: "box", version: null });
    const first = await probeAndUpsertDirectConnection(core, prepareDirectConnection(draft("box.local")), probe);
    const moved = await probeAndUpsertDirectConnection(core, prepareDirectConnection(draft("box.lan", "7400")), probe);
    expect(moved).toEqual({ hostId: first.hostId, serverId: "srv_box", hostname: "box", isNewHost: false });
    expect(core.registry.entry(first.hostId)?.url).toBe("ws://box.lan:7400/ws");
    expect(core.registry.entries().filter((e) => e.kind === "remote").length).toBe(1);
    core.dispose();
  });

  test("a failed save after a good probe is a HostSaveError", async () => {
    const core = createCore({ persist: false, autoConnect: false, includeLocal: true });
    await core.registry.ready;
    core.registry.upsertHost = async () => {
      throw new Error("disk full");
    };
    let error: unknown = null;
    try {
      await probeAndUpsertDirectConnection(core, prepareDirectConnection(draft("box.local")), async () => ({ serverId: "srv_box", hostname: "box", version: null }));
    } catch (e) {
      error = e;
    }
    expect(error instanceof HostSaveError).toBe(true);
    expect((error as Error).message).toBe("Couldn't save the host: disk full");
    core.dispose();
  });

  test("a refused probe saves nothing", async () => {
    const core = createCore({ persist: false, autoConnect: false, includeLocal: true });
    await core.registry.ready;
    const before = core.registry.entries().length;
    let error: unknown = null;
    try {
      await probeAndUpsertDirectConnection(core, prepareDirectConnection(draft("nowhere")), async () => {
        throw new HostProbeError("connect ECONNREFUSED", { reason: "connect ECONNREFUSED", lastError: null });
      });
    } catch (e) {
      error = e;
    }
    expect(error instanceof HostProbeError).toBe(true);
    expect(core.registry.entries().length).toBe(before);
    core.dispose();
  });
});

describe("appearance", () => {
  test("the registry keeps the local host's name, color and badge on this device", async () => {
    const core = createCore({ persist: false, autoConnect: false, includeLocal: true });
    await core.registry.ready;
    const local = core.host("local")!;
    core.registry.setLocalUrl("ws://127.0.0.1:3737/ws", "srv_local");
    expect(hostLabel(local)).toBe("srv_local");
    await renameHost(core, local, " Studio ");
    expect(hostLabel(local)).toBe("Studio");
    await core.registry.setHostColor("local", "blue");
    await core.registry.setHostBadgeDisplay("local", "name");
    expect(core.registry.appearance("local")).toEqual({ color: "blue", badgeDisplay: "name" });
    // Removing the host forgets them.
    await core.registry.removeHost("local");
    expect(core.registry.localRemoved()).toBe(true);
    core.dispose();
  });

  test("the badge defaults: the local host hides it, remotes show the name", () => {
    expect(resolveHostBadgeDisplay({ appearance: { color: "none", badgeDisplay: null }, isLocalHost: true })).toBe("hidden");
    expect(resolveHostBadgeDisplay({ appearance: { color: "none", badgeDisplay: null }, isLocalHost: false })).toBe("name");
    expect(resolveHostBadgeDisplay({ appearance: { color: "none", badgeDisplay: "icon" }, isLocalHost: true })).toBe("icon");
  });
});

describe("Add backup address", () => {
  const draft = (address: string, clientId = "", clientSecret = ""): BackupRouteDraft => ({ address, clientId, clientSecret });

  test("the access token is optional but whole, and only on a wss:// address", () => {
    expect(backupRouteIssues(draft("wss://hoorse.example.com"))).toEqual({});
    expect(backupRouteIssues(draft(""))).toEqual({ address: "Enter the backup's address." });
    expect(backupRouteIssues(draft("wss://hoorse.example.com", "id"))).toEqual({ clientSecret: "Enter the client secret too." });
    expect(backupRouteIssues(draft("wss://hoorse.example.com", "", "secret"))).toEqual({ clientId: "Enter the client ID too." });
    expect(backupRouteIssues(draft("ws://192.168.0.20:3737", "id", "secret"))).toEqual({ clientId: "An access token needs a wss:// address." });
  });

  test("goes through the host's connection with the token as Cloudflare Access headers", async () => {
    const core = createCore({ persist: false, autoConnect: false, includeLocal: true });
    await core.registry.ready;
    const host = core.host("local")!;
    const sent: unknown[] = [];
    const link = Object.create(host.link, {
      addBackupRoute: { value: async (input: unknown) => (sent.push(input), host.entry()) },
    }) as typeof host.link;
    const recording = Object.create(host, { link: { value: link } }) as typeof host;
    await addBackupRoute(recording, draft(" wss://hoorse.example.com ", " id ", " secret "));
    await addBackupRoute(recording, draft("ws://100.64.0.7:3737"));
    expect(sent).toEqual([
      { address: "wss://hoorse.example.com", headers: { "CF-Access-Client-Id": "id", "CF-Access-Client-Secret": "secret" } },
      { address: "ws://100.64.0.7:3737" },
    ]);
    core.dispose();
  });

  test("core's connection refuses until a session can vouch for the host's key", async () => {
    const core = createCore({ persist: false, autoConnect: false, includeLocal: true });
    await core.registry.ready;
    const saved = await core.registry.probeAndUpsert({ url: "ws://100.64.0.7:3737/ws" }, { probe: async () => ({ serverId: "srv_ts", hostname: "ts", version: null }) });
    const host = core.host(saved.entry.id)!;
    // The refusal is HostConnection's own, not a missing method.
    expect(typeof host.link.addBackupRoute).toBe("function");
    const failure = await addBackupRoute(host, draft("wss://hoorse.example.com")).catch((error: unknown) => error);
    expect(failure instanceof Error ? failure.message : String(failure)).toBe("Connect to the host first.");
    expect(core.registry.entry(saved.entry.id)?.backups ?? []).toEqual([]);
    core.dispose();
  });
});

test("a saved host record in today's format loads: the picker shows its name and its address", async () => {
  await Storage.clear();
  await Storage.setItem(
    "core.hosts.v1",
    JSON.stringify({
      remotes: [{ id: "host_laptop1", kind: "remote", label: "laptop", url: "ws://100.64.0.5:3737/ws", serverId: "srv_laptop", createdAt: "2026-12-01T11:00:00.000Z" }],
    }),
  );
  const core = createCore({ persist: true, includeLocal: true, autoConnect: false, tails: null });
  await core.registry.ready;
  const host = core.host("host_laptop1")!;
  expect(hostLabel(host)).toBe("laptop");
  expect(formatHostAddress(host)).toBe("100.64.0.5:3737");
  core.dispose();
  await Storage.clear();
});

test("a host is named by its daemon's hostname when this device saved no name, and reads the address it is reached at", () => {
  const core = createFixtureCore({ localHostname: "laptop", localLabel: "", offlineHost: false });
  const local = core.host("local")!;
  expect(hostLabel(local)).toBe("laptop");
  expect(formatHostAddress(local)).toBe("127.0.0.1:3737");
  core.dispose();
});
