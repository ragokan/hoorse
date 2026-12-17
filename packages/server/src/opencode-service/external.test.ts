import { expect, test, spyOn } from "bun:test";
import { Service } from "@opencode/client/service";
import { mkdir, mkdtemp, readFile, writeFile, rm, chmod } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openCodeConnection } from "./index.js";
import { createIsolatedService } from "./test-instance.js";
import { getAvailablePort } from "../../../../test-utils/ports";
import { OpenCodeConnection } from "../opencode/connection.js";
import { openCodeEnvironment } from "../../../../test-utils/opencode.js";
import { TESTED_OPENCODE_VERSION } from "@hoorse/protocol/opencode-version";

test.each(["absent", "stale"] as const)(
  "native discovery uses running registration when the configured URL is %s",
  async (configuredURL) => {
    const fixture = await createIsolatedService();
    try {
      const registration = await fixture.start();
      // Launch settings describe the next launch, not the already-running service's credentials.
      await writeFile(
        join(fixture.root, "config/opencode/service.json"),
        JSON.stringify({ password: "unused-next-launch-fixture" }),
      );
      const external = {
        passwordSource: "native" as const,
        ...(configuredURL === "stale"
          ? { url: `http://127.0.0.1:${await getAvailablePort()}` }
          : {}),
      };
      const connection = new OpenCodeConnection(
        openCodeConnection({ mode: "external", ...external }, fixture.environment),
      );
      const endpoint = await connection.endpoint();
      expect(endpoint.url).toBe(registration.url);
      const response = await connection.fetch(endpoint, "/api/info", {
        signal: AbortSignal.timeout(2000),
      });
      expect(response.status).toBe(200);
      expect((await response.json()).pid).toBe(registration.pid);
    } finally {
      await fixture.close();
    }
  },
  30000,
);

test("the shared mode connects the daemon through the native registration", async () => {
  const fixture = await createIsolatedService();
  try {
    const registration = await fixture.start();
    const connection = new OpenCodeConnection(openCodeConnection({}, fixture.environment));
    const endpoint = await connection.endpoint();
    expect(endpoint.url).toBe(registration.url);
    const response = await connection.fetch(endpoint, "/api/info", {
      signal: AbortSignal.timeout(2000),
    });
    expect((await response.json()).pid).toBe(registration.pid);
  } finally {
    await fixture.close();
  }
}, 30000);

test("native discovery never falls back to a configured endpoint without a registration", async () => {
  const root = await mkdtemp(join(tmpdir(), "hoorse-native-missing-"));
  let requests = 0;
  const server = Bun.serve({
    development: true,
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      requests++;
      return Response.json({ pid: process.pid, version: TESTED_OPENCODE_VERSION });
    },
  });
  try {
    const env = openCodeEnvironment(root);
    await mkdir(join(root, "config/opencode"), { recursive: true });
    await writeFile(
      join(root, "config/opencode/service.json"),
      JSON.stringify({ password: "fixture" }),
      {
        mode: 0o600,
      },
    );
    const external = { url: server.url.origin, passwordSource: "native" as const };
    const connection = new OpenCodeConnection(
      openCodeConnection({ mode: "external", ...external }, env),
    );
    await expect(connection.endpoint()).rejects.toMatchObject({ code: "opencode_unavailable" });
    expect(requests).toBe(0);
    expect(
      await readFile(join(root, "state/opencode/service.json"), "utf8").catch(() => "absent"),
    ).toBe("absent");
    const manual = new OpenCodeConnection(
      openCodeConnection(
        {
          mode: "external",
          url: server.url.origin,
          password: "fixture",
        },
        env,
      ),
    );
    await manual.requireTestedVersion(await manual.endpoint());
    expect(requests).toBe(1);
  } finally {
    await server.stop(true);
    await rm(root, { recursive: true, force: true });
  }
});

test.each(["missing", "different"] as const)(
  "outage diagnostics identify a listener with a %s registration",
  async (registration) => {
    const fixture = await createIsolatedService();
    const holder = Bun.serve({
      development: true,
      hostname: "127.0.0.1",
      port: fixture.port,
      fetch: () => new Response(null, { status: 401 }),
    });
    try {
      const registeredPID = process.pid + 10_000_000;
      await mkdir(join(fixture.root, "state/opencode"), { recursive: true });
      if (registration === "different")
        await writeFile(
          fixture.registrationFile,
          JSON.stringify({
            id: "stale",
            pid: registeredPID,
            version: TESTED_OPENCODE_VERSION,
            url: holder.url.origin,
            password: "PRIVATE_REGISTRATION_SENTINEL",
          }),
          { mode: 0o600 },
        );
      const external = { mode: "external" as const, passwordSource: "native" as const };
      const options = openCodeConnection(external, fixture.environment);
      const connection = new OpenCodeConnection(options);
      await expect(connection.endpoint()).rejects.toMatchObject({ code: "opencode_unavailable" });
      const context = await connection.unavailableContext();
      expect(context).toMatchObject({
        reason: registration === "different" ? "listener_mismatch" : "unverified_listener",
        port: fixture.port,
        registeredPID: registration === "different" ? registeredPID : undefined,
        listenerPID: process.pid,
        listenerCommand: "bun",
      });
      expect(JSON.stringify(context)).not.toContain("PRIVATE_REGISTRATION_SENTINEL");
    } finally {
      await holder.stop(true);
      await fixture.close();
    }
  },
);

test("outage diagnostics distinguish an unresponsive OpenCode process from a foreign listener", async () => {
  const fixture = await createIsolatedService();
  let healthy = false;
  const holder = Bun.serve({
    development: true,
    hostname: "127.0.0.1",
    port: fixture.port,
    fetch: () =>
      healthy
        ? Response.json({ pid: process.pid, version: TESTED_OPENCODE_VERSION })
        : new Response(null, { status: 401 }),
  });
  try {
    await mkdir(join(fixture.root, "state/opencode"), { recursive: true });
    await writeFile(
      fixture.registrationFile,
      JSON.stringify({
        id: "registered",
        pid: process.pid,
        version: TESTED_OPENCODE_VERSION,
        url: holder.url.origin,
        password: "PRIVATE_REGISTERED_SENTINEL",
      }),
      { mode: 0o600 },
    );
    const connection = new OpenCodeConnection(
      openCodeConnection({ mode: "external", passwordSource: "native" }, fixture.environment),
    );
    expect(await connection.unavailableContext()).toMatchObject({
      reason: "registered_unresponsive",
      listenerPID: process.pid,
    });
    healthy = true;
    expect((await connection.endpoint()).url).toBe(holder.url.origin);
  } finally {
    await holder.stop(true);
    await fixture.close();
  }
});

test.each([
  "insecure",
  "wildcard",
  "remote",
  "credentials",
  "path",
  "query",
  "fragment",
  "malformed",
  "missing-auth",
  "wrong-pid",
  "wrong-version",
  "unhealthy",
  "replaced",
] as const)(
  "native registration refuses %s without falling back or leaking credentials",
  async (failure) => {
    const root = await mkdtemp(join(tmpdir(), "hoorse-native-refusal-"));
    const file = join(root, "state/opencode/service.json");
    let requests = 0;
    let invalid = false;
    const server = Bun.serve({
      development: true,
      hostname: "127.0.0.1",
      port: 0,
      async fetch() {
        requests++;
        if (invalid && failure === "replaced") await writeFile(file, "{}");
        const status = invalid && failure === "unhealthy" ? 503 : 200;
        return Response.json({ pid: process.pid, version: TESTED_OPENCODE_VERSION }, { status });
      },
    });
    const discover = spyOn(Service, "discover");
    try {
      await mkdir(join(root, "state/opencode"), { recursive: true });
      const record = {
        id: "fixture",
        pid: process.pid,
        version: TESTED_OPENCODE_VERSION,
        url: server.url.origin,
        password: "REGISTRATION_PRIVATE_SENTINEL",
      };
      await writeFile(file, JSON.stringify(record), { mode: 0o600 });
      const options = openCodeConnection(
        { mode: "external", passwordSource: "native" },
        openCodeEnvironment(root),
      );
      expect(options.serviceFile).toBe(file);
      const connection = new OpenCodeConnection(options);
      expect((await connection.endpoint()).url).toBe(server.url.origin);
      discover.mockClear();
      requests = 0;
      invalid = true;
      const probes = ["wrong-pid", "wrong-version", "unhealthy", "replaced"].includes(failure);
      if (!probes) discover.mockResolvedValue(undefined); // A broken address guard must not send credentials.
      const badURLs: Record<string, string> = {
        wildcard: server.url.origin.replace("127.0.0.1", "0.0.0.0"),
        remote: "http://192.0.2.1:1",
        credentials: server.url.origin.replace(
          "http://",
          "http://user:REGISTRATION_PRIVATE_SENTINEL@",
        ),
        path: `${server.url.origin}/nested`,
        query: `${server.url.origin}/?secret=REGISTRATION_PRIVATE_SENTINEL`,
        fragment: `${server.url.origin}/#REGISTRATION_PRIVATE_SENTINEL`,
      };
      if (badURLs[failure]) record.url = badURLs[failure];
      if (failure === "wrong-pid") record.pid++;
      if (failure === "wrong-version") record.version = "0.0.0";
      let text = JSON.stringify(record);
      if (failure === "malformed") text = '{"password":"REGISTRATION_PRIVATE_SENTINEL" broken';
      if (failure === "missing-auth") text = JSON.stringify({ ...record, password: undefined });
      await writeFile(file, text);
      if (failure === "insecure") await chmod(file, 0o644);
      await expect(connection.endpoint()).rejects.toMatchObject({
        code: "opencode_unavailable",
        message: "OpenCode is unavailable",
      });
      expect(discover).toHaveBeenCalledTimes(probes ? 1 : 0);
      expect(requests).toBe(probes ? 1 : 0);
    } finally {
      discover.mockRestore();
      await server.stop(true);
      await rm(root, { recursive: true, force: true });
    }
  },
);

test.each(["0.0.0", "unrecognized", "99.0.0"])(
  "native discovery preserves Hoorse's read and mutation version policy for %s",
  async (version) => {
    const root = await mkdtemp(join(tmpdir(), "hoorse-native-policy-"));
    let pid = process.pid;
    let current = TESTED_OPENCODE_VERSION;
    let reads = 0;
    const server = Bun.serve({
      development: true,
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        reads++;
        return Response.json({ pid, version: current });
      },
    });
    try {
      await mkdir(join(root, "state/opencode"), { recursive: true });
      const file = join(root, "state/opencode/service.json");
      const record = { id: "fixture", url: server.url.origin, password: "stable-fixture" };
      await writeFile(file, JSON.stringify({ ...record, pid, version: current }), { mode: 0o600 });
      const env = openCodeEnvironment(root);
      const external = { passwordSource: "native" as const };
      const connection = new OpenCodeConnection(
        openCodeConnection({ mode: "external", ...external }, env),
      );
      await connection.requireTestedVersion(await connection.endpoint());
      expect(reads).toBe(1);
      pid++;
      current = version;
      await writeFile(file, JSON.stringify({ ...record, pid, version }));
      const replacement = await connection.endpoint();
      if (version === "99.0.0") await connection.requireTestedVersion(replacement);
      else
        await expect(connection.requireTestedVersion(replacement)).rejects.toMatchObject({
          code: "version_mismatch",
        });
      expect(reads).toBe(2); // SDK discovery only, no duplicate custom health/version probe.
      expect(
        (await connection.fetch(replacement, "/api/info", { signal: AbortSignal.timeout(2000) }))
          .status,
      ).toBe(200);
      expect(reads).toBe(3); // One explicit read after the two discovery proofs.
    } finally {
      await server.stop(true);
      await rm(root, { recursive: true, force: true });
    }
  },
);

test("native registration credentials are resolved afresh and require private modes", async () => {
  const root = await mkdtemp(join(tmpdir(), "hoorse-native-source-"));
  let password = "first-fixture";
  const server = Bun.serve({
    development: true,
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      if (
        request.headers.get("authorization") !==
        `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`
      )
        return new Response(null, { status: 401 });
      return Response.json({ pid: process.pid, version: TESTED_OPENCODE_VERSION });
    },
  });
  try {
    await mkdir(join(root, "state/opencode"), { recursive: true });
    const file = join(root, "state/opencode/service.json");
    const registration = {
      id: "fixture",
      pid: process.pid,
      version: TESTED_OPENCODE_VERSION,
      url: server.url.origin,
    };
    await writeFile(file, JSON.stringify({ ...registration, password }), { mode: 0o600 });
    const connection = new OpenCodeConnection(
      openCodeConnection({ mode: "external", passwordSource: "native" }, openCodeEnvironment(root)),
    );
    const first = await connection.endpoint();
    expect(
      (await connection.fetch(first, "/api/info", { signal: AbortSignal.timeout(2000) })).status,
    ).toBe(200);
    password = "rotated-fixture";
    await writeFile(file, JSON.stringify({ ...registration, password }));
    const rotated = await connection.endpoint();
    expect(
      (await connection.fetch(rotated, "/api/info", { signal: AbortSignal.timeout(2000) })).status,
    ).toBe(200);
    expect(
      (await connection.fetch(first, "/api/info", { signal: AbortSignal.timeout(2000) })).status,
    ).toBe(401);
    await chmod(file, 0o644);
    await expect(connection.endpoint()).rejects.toMatchObject({ code: "opencode_unavailable" });
  } finally {
    await server.stop(true);
    await rm(root, { recursive: true, force: true });
  }
});

test("a changed native credential invalidates the cached instance version", async () => {
  const root = await mkdtemp(join(tmpdir(), "hoorse-native-version-"));
  let password = "first-fixture";
  let version = TESTED_OPENCODE_VERSION;
  let reads = 0;
  const server = Bun.serve({
    development: true,
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      if (
        request.headers.get("authorization") !==
        `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`
      )
        return new Response(null, { status: 401 });
      reads++;
      return Response.json({ pid: process.pid, version });
    },
  });
  try {
    await mkdir(join(root, "state/opencode"), { recursive: true });
    const file = join(root, "state/opencode/service.json");
    const registration = { id: "fixture", pid: process.pid, url: server.url.origin };
    await writeFile(file, JSON.stringify({ ...registration, version, password }), { mode: 0o600 });
    const connection = new OpenCodeConnection(
      openCodeConnection(
        { mode: "external", url: server.url.origin, passwordSource: "native" },
        openCodeEnvironment(root),
      ),
    );
    await connection.requireTestedVersion(await connection.endpoint());
    password = "rotated-fixture";
    version = "0.0.0";
    await writeFile(file, JSON.stringify({ ...registration, version, password }));
    await expect(
      connection.requireTestedVersion(await connection.endpoint()),
    ).rejects.toMatchObject({ code: "version_mismatch" });
    expect(reads).toBe(2);
  } finally {
    await server.stop(true);
    await rm(root, { recursive: true, force: true });
  }
});

test("a native server that stalls past the proof's 2 s window is proven on the next attempt", async () => {
  const root = await mkdtemp(join(tmpdir(), "hoorse-native-stall-"));
  let requests = 0;
  const server = Bun.serve({
    development: true,
    hostname: "127.0.0.1",
    port: 0,
    async fetch() {
      // The first health request meets a blocked server, as on a host under CI load (19:51 on
      // 11-12: calls already in flight waited 5 s and succeeded while new ones failed at 2 s).
      if (++requests === 1) await Bun.sleep(2_400);
      return Response.json({ pid: process.pid, version: TESTED_OPENCODE_VERSION });
    },
  });
  try {
    await mkdir(join(root, "state/opencode"), { recursive: true });
    await writeFile(
      join(root, "state/opencode/service.json"),
      JSON.stringify({
        id: "fixture",
        pid: process.pid,
        version: TESTED_OPENCODE_VERSION,
        url: server.url.origin,
        password: "stall-fixture",
      }),
      { mode: 0o600 },
    );
    const connection = new OpenCodeConnection(
      openCodeConnection({ mode: "external", passwordSource: "native" }, openCodeEnvironment(root)),
    );
    expect((await connection.endpoint()).url).toBe(server.url.origin);
    expect(requests).toBe(2);
  } finally {
    await server.stop(true);
    await rm(root, { recursive: true, force: true });
  }
}, 15_000);
