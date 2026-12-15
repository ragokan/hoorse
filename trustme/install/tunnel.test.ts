import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startFakeCloudflare } from "./test/fakes/fake-cloudflare";
import {
  parseTunnelArgs,
  repointIngress,
  switchTunnel,
  type IngressRule,
  type TunnelOptions,
} from "./tunnel";

function baseIngress(): IngressRule[] {
  return [
    {
      hostname: "app.example.test",
      service: "http://127.0.0.1:4321",
      originRequest: {
        access: {
          required: true,
          teamName: "team.example.cloudflareaccess.com",
          audTag: ["aud-app"],
        },
      },
    },
    {
      hostname: "note.example.test",
      service: "http://127.0.0.1:8787",
      originRequest: { httpHostHeader: "note.example.test" },
    },
    {
      service: "http_status:404",
    },
  ];
}

function options(apiBase: string, extra: Partial<TunnelOptions> = {}): TunnelOptions {
  return {
    direction: "to-daemon",
    hostname: "note.example.test",
    oldUrl: "http://127.0.0.1:8787",
    newUrl: "http://127.0.0.1:3739",
    accountId: "acct-test",
    tunnelId: "tun-test",
    token: "cloudflare-secret-token",
    apiBase,
    tokenFile: "/nonexistent",
    skipReachability: true,
    dryRun: false,
    ...extra,
  };
}

describe("trustme tunnel switch", () => {
  test("repointIngress swaps only the service and keeps every other rule and originRequest identical", () => {
    const ingress = baseIngress();
    const plan = repointIngress(
      ingress,
      "note.example.test",
      "http://127.0.0.1:8787",
      "http://127.0.0.1:3739",
    );
    expect(plan.changed).toBe(true);
    expect(plan.ingress[0]).toEqual(ingress[0]);
    expect(plan.ingress[1]).toEqual({ ...ingress[1], service: "http://127.0.0.1:3739" });
    expect(plan.ingress[1]?.originRequest).toEqual({ httpHostHeader: "note.example.test" });
    expect(plan.ingress[2]).toEqual({ service: "http_status:404" });
    // The input is never mutated.
    expect(ingress[1]?.service).toBe("http://127.0.0.1:8787");
  });

  test("repointIngress refuses a missing rule, a duplicate rule, an unexpected current target, and reports no-op at target", () => {
    const ingress = baseIngress();
    expect(() =>
      repointIngress(
        ingress,
        "missing.example.test",
        "http://127.0.0.1:8787",
        "http://127.0.0.1:3739",
      ),
    ).toThrow(/exactly one ingress rule/);
    const duplicate = [
      ...ingress,
      { hostname: "NOTE.EXAMPLE.TEST", service: "http://127.0.0.1:8787" },
    ];
    expect(() =>
      repointIngress(
        duplicate,
        "note.example.test",
        "http://127.0.0.1:8787",
        "http://127.0.0.1:3739",
      ),
    ).toThrow(/found 2/);
    expect(() =>
      repointIngress(
        [{ hostname: "note.example.test", service: "http://127.0.0.1:9999" }],
        "note.example.test",
        "http://127.0.0.1:8787",
        "http://127.0.0.1:3739",
      ),
    ).toThrow(/not http:\/\/127\.0\.0\.1:8787; refusing to guess/);
    const already = repointIngress(
      [{ hostname: "note.example.test", service: "http://127.0.0.1:3739" }],
      "note.example.test",
      "http://127.0.0.1:8787",
      "http://127.0.0.1:3739",
    );
    expect(already.changed).toBe(false);
  });

  test("switchTunnel PUTs the merged configuration, verifies the read-back, and rollback restores it", async () => {
    const initial = { ingress: baseIngress(), "warp-routing": { enabled: false } };
    const cloudflare = startFakeCloudflare({
      accountId: "acct-test",
      tunnelId: "tun-test",
      token: "cloudflare-secret-token",
      config: initial,
    });
    try {
      const switched = await switchTunnel(options(cloudflare.url));
      expect(switched.code).toBe(0);
      expect(switched.lines.join("\n")).toContain(
        "switched note.example.test to http://127.0.0.1:3739",
      );
      expect(cloudflare.config().ingress[1]?.service).toBe("http://127.0.0.1:3739");
      expect(cloudflare.config().ingress[0]).toEqual(initial.ingress[0]);
      expect(cloudflare.config()["warp-routing"]).toEqual({ enabled: false });
      expect(cloudflare.calls.map((call) => call.method)).toEqual(["GET", "PUT", "GET"]);
      // The PUT body carried every rule, including the Access originRequest, not just the changed one.
      const put = cloudflare.calls.find((call) => call.method === "PUT")!.body as {
        config: { ingress: IngressRule[] };
      };
      expect(put.config.ingress).toEqual(cloudflare.config().ingress);
      expect(put.config.ingress[0]?.originRequest).toEqual(initial.ingress[0]?.originRequest);

      // A second run is a no-op: no PUT, no GET beyond the single read.
      const again = await switchTunnel(options(cloudflare.url));
      expect(again.code).toBe(0);
      expect(again.lines.join("\n")).toContain(
        "already at http://127.0.0.1:3739; nothing to change",
      );
      expect(cloudflare.calls.map((call) => call.method)).toEqual(["GET", "PUT", "GET", "GET"]);

      // Rollback sends the old URL back, keeping Access.
      const rolled = await switchTunnel(options(cloudflare.url, { direction: "rollback" }));
      expect(rolled.code).toBe(0);
      expect(cloudflare.config().ingress[1]?.service).toBe("http://127.0.0.1:8787");
      expect(cloudflare.config().ingress[0]?.originRequest).toEqual(
        initial.ingress[0]?.originRequest,
      );
    } finally {
      cloudflare.stop();
    }
  });

  test("dry-run reads the configuration but never PUTs", async () => {
    const cloudflare = startFakeCloudflare({
      accountId: "acct-test",
      tunnelId: "tun-test",
      token: "cloudflare-secret-token",
      config: { ingress: baseIngress() },
    });
    try {
      const result = await switchTunnel(options(cloudflare.url, { dryRun: true }));
      expect(result.code).toBe(0);
      expect(result.lines.join("\n")).toContain("[dry-run] would PUT the configuration");
      expect(cloudflare.calls.map((call) => call.method)).toEqual(["GET"]);
    } finally {
      cloudflare.stop();
    }
  });

  test("an unexpected current target is refused and the configuration is untouched", async () => {
    const ingress = baseIngress();
    ingress[1] = { ...ingress[1], service: "http://127.0.0.1:7000" };
    const cloudflare = startFakeCloudflare({
      accountId: "acct-test",
      tunnelId: "tun-test",
      token: "cloudflare-secret-token",
      config: { ingress },
    });
    try {
      const result = await switchTunnel(options(cloudflare.url));
      expect(result.code).toBe(3);
      expect(result.lines.join("\n")).toContain("refusing to guess");
      expect(cloudflare.calls.map((call) => call.method)).toEqual(["GET"]);
      expect(cloudflare.config().ingress[1]?.service).toBe("http://127.0.0.1:7000");
    } finally {
      cloudflare.stop();
    }
  });

  test("without a token it prints the dashboard steps and exits 4, never making a request", async () => {
    const result = await switchTunnel(options("http://127.0.0.1:9", { token: undefined }));
    expect(result.code).toBe(4);
    const text = result.lines.join("\n");
    expect(text).toContain("Networks -> Tunnels");
    expect(text).toContain("Public Hostnames -> note.example.test -> Edit");
    expect(text).toContain("http://127.0.0.1:3739");
  });

  test("a 403 token is refused (exit 3) with the dashboard steps and the token never appears in the output", async () => {
    const cloudflare = startFakeCloudflare({
      accountId: "acct-test",
      tunnelId: "tun-test",
      token: "different-token",
      config: { ingress: baseIngress() },
    });
    try {
      const secret = "super-secret-api-token-value";
      const result = await switchTunnel(options(cloudflare.url, { token: secret }));
      expect(result.code).toBe(3);
      const text = result.lines.join("\n");
      expect(text).toContain("lacks tunnel-edit access");
      expect(text).toContain("Public Hostnames -> note.example.test -> Edit");
      expect(text).not.toContain(secret);
      expect(cloudflare.calls.map((call) => call.method)).toEqual([]);
    } finally {
      cloudflare.stop();
    }
  });

  test("parseTunnelArgs requires --hostname, one of the direction flags, and reads the token file only when private", async () => {
    const dir = mkdtempSync(join(tmpdir(), "trustme-tunnel-test-"));
    try {
      expect(() => parseTunnelArgs(["--to-daemon"], "/home/alex", {})).toThrow(/--hostname/);
      expect(() => parseTunnelArgs(["--hostname", "note.example.test"], "/home/alex", {})).toThrow(
        /exactly one of --to-daemon or --rollback/,
      );
      expect(() =>
        parseTunnelArgs(
          ["--to-daemon", "--rollback", "--hostname", "note.example.test"],
          "/home/alex",
          {},
        ),
      ).toThrow(/exactly one/);
      const parsed = parseTunnelArgs(
        ["--to-daemon", "--hostname", "NOTE.EXAMPLE.TEST", "--account-id", "a", "--tunnel-id", "t"],
        "/home/alex",
        { CLOUDFLARE_API_TOKEN: "env-token" },
      );
      expect(parsed.hostname).toBe("note.example.test");
      expect(parsed.token).toBe("env-token");
      expect(parsed.oldUrl).toBe("http://127.0.0.1:8787");
      expect(parsed.newUrl).toBe("http://127.0.0.1:3739");
      const back = parseTunnelArgs(
        ["--rollback", "--hostname", "note.example.test"],
        "/home/alex",
        {},
      );
      expect(back.direction).toBe("rollback");
      expect(back.token).toBeUndefined();
      expect(back.tokenFile).toBe("/home/alex/.trustme/cloudflare-api-token");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("reachability refusal: nothing listening on the target refuses before any API call", async () => {
    const cloudflare = startFakeCloudflare({
      accountId: "acct-test",
      tunnelId: "tun-test",
      token: "cloudflare-secret-token",
      config: { ingress: baseIngress() },
    });
    // A loopback listener for the old URL only.
    const listener = Bun.listen({
      hostname: "127.0.0.1",
      port: 0,
      socket: { data() {}, open() {} },
    });
    const free = await new Promise<number>((resolve) => {
      const probe = Bun.listen({
        hostname: "127.0.0.1",
        port: 0,
        socket: { data() {}, open() {} },
      });
      const port = probe.port;
      probe.stop(true);
      resolve(port);
    });
    try {
      const result = await switchTunnel(
        options(cloudflare.url, {
          skipReachability: false,
          oldUrl: `http://127.0.0.1:${listener.port}`,
          newUrl: `http://127.0.0.1:${free}`,
        }),
      );
      expect(result.code).toBe(3);
      expect(result.lines.join("\n")).toContain("nothing is listening at http://127.0.0.1:" + free);
      expect(cloudflare.calls.map((call) => call.method)).toEqual([]);
    } finally {
      listener.stop(true);
      cloudflare.stop();
    }
  });
});
