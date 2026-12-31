import { expect, test, spyOn } from "bun:test";
import { Service } from "@opencode/client/service";
import { mkdir, mkdtemp, readFile, rm, writeFile, chmod } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openCodeConnection } from "./index.js";
import { createIsolatedService } from "./test-instance.js";
import { getAvailablePort } from "../../../../test-utils/ports";
import { OpenCodeConnection } from "../opencode/connection.js";
import { OpenCodeBridge } from "../opencode/index.js";
import { waitFor } from "../../../../test-utils/bun.js";
import { openCodeEnvironment } from "../../../../test-utils/opencode.js";
import { TESTED_OPENCODE_VERSION } from "@hoorse/protocol/opencode-version";
import { closing, stopping } from "../../../../test-utils/closing.js";
import { removeAfter } from "../../../../test-utils/remove-after.js";

test.each(["absent", "stale"] as const)(
  "native discovery uses running registration when the configured URL is %s",
  async (configuredURL) => {
    await using fixture = closing(await createIsolatedService());
    const registration = await fixture.start();
    // Launch settings describe the next launch, not the already-running service's credentials.
    await writeFile(
      join(fixture.root, "config/opencode/service.json"),
      JSON.stringify({ password: "unused-next-launch-fixture" }),
    );
    const external = {
      passwordSource: "native" as const,
      ...(configuredURL === "stale" ? { url: `http://127.0.0.1:${await getAvailablePort()}` } : {}),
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
  },
  30000,
);

test("the shared mode connects the daemon through the native registration", async () => {
  await using fixture = closing(await createIsolatedService());
  const registration = await fixture.start();
  const connection = new OpenCodeConnection(openCodeConnection({}, fixture.environment));
  const endpoint = await connection.endpoint();
  expect(endpoint.url).toBe(registration.url);
  const response = await connection.fetch(endpoint, "/api/info", {
    signal: AbortSignal.timeout(2000),
  });
  expect((await response.json()).pid).toBe(registration.pid);
}, 30000);

test("native discovery never falls back to a configured endpoint without a registration", async () => {
  const root = await mkdtemp(join(tmpdir(), "hoorse-native-missing-"));
  using _removal = removeAfter(root);
  let requests = 0;
  await using server = stopping(
    Bun.serve({
      development: true,
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        requests++;
        return Response.json({ pid: process.pid, version: TESTED_OPENCODE_VERSION });
      },
    }),
  );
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
});

test.each(["missing", "different"] as const)(
  "outage diagnostics identify a listener with a %s registration",
  async (registration) => {
    await using fixture = closing(await createIsolatedService());
    await using holder = stopping(
      Bun.serve({
        development: true,
        hostname: "127.0.0.1",
        port: fixture.port,
        fetch: () => new Response(null, { status: 401 }),
      }),
    );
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
  },
);

test("outage diagnostics distinguish an unresponsive OpenCode process from a foreign listener", async () => {
  await using fixture = closing(await createIsolatedService());
  let healthy = false;
  await using holder = stopping(
    Bun.serve({
      development: true,
      hostname: "127.0.0.1",
      port: fixture.port,
      fetch: () =>
        healthy
          ? Response.json({ pid: process.pid, version: TESTED_OPENCODE_VERSION })
          : new Response(null, { status: 401 }),
    }),
  );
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
    using _removal = removeAfter(root);
    const file = join(root, "state/opencode/service.json");
    let requests = 0;
    let invalid = false;
    await using server = stopping(
      Bun.serve({
        development: true,
        hostname: "127.0.0.1",
        port: 0,
        async fetch() {
          requests++;
          if (invalid && failure === "replaced") await writeFile(file, "{}");
          const status = invalid && failure === "unhealthy" ? 503 : 200;
          return Response.json({ pid: process.pid, version: TESTED_OPENCODE_VERSION }, { status });
        },
      }),
    );
    using discover = spyOn(Service, "discover");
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
    connection.forget(); // The event stream dropped.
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
    if (failure === "wrong-pid") record.pid = process.ppid;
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
  },
);

test.each(["0.0.0", "unrecognized", "99.0.0"])(
  "native discovery preserves Hoorse's read and mutation version policy for %s",
  async (version) => {
    const root = await mkdtemp(join(tmpdir(), "hoorse-native-policy-"));
    using _removal = removeAfter(root);
    let pid = process.pid;
    let current = TESTED_OPENCODE_VERSION;
    let reads = 0;
    await using server = stopping(
      Bun.serve({
        development: true,
        hostname: "127.0.0.1",
        port: 0,
        fetch() {
          reads++;
          return Response.json({ pid, version: current });
        },
      }),
    );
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
    pid = process.ppid;
    current = version;
    connection.forget(); // The event stream dropped.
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
  },
);

test("rotated native credentials are used after the 401, and a proof requires private modes", async () => {
  const root = await mkdtemp(join(tmpdir(), "hoorse-native-source-"));
  using _removal = removeAfter(root);
  let password = "first-fixture";
  await using server = stopping(
    Bun.serve({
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
    }),
  );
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
  expect(
    (await connection.fetch(first, "/api/info", { signal: AbortSignal.timeout(2000) })).status,
  ).toBe(401);
  await writeFile(file, JSON.stringify({ ...registration, password }));
  // The old password is never sent again, though a caller still holds it.
  await expect(
    connection.fetch(first, "/api/info", { signal: AbortSignal.timeout(2000) }),
  ).rejects.toMatchObject({ code: "opencode_unavailable" });
  const rotated = await connection.endpoint();
  expect(
    (await connection.fetch(rotated, "/api/info", { signal: AbortSignal.timeout(2000) })).status,
  ).toBe(200);
  await chmod(file, 0o644);
  connection.forget(); // The event stream dropped.
  await expect(connection.endpoint()).rejects.toMatchObject({ code: "opencode_unavailable" });
});

test("a native registration that names anything but a bare loopback http endpoint is refused before any request", async () => {
  const root = await mkdtemp(join(tmpdir(), "hoorse-native-endpoint-"));
  using _removal = removeAfter(root);
  const requests: string[] = [];
  await using server = stopping(
    Bun.serve({
      development: true,
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        requests.push(new URL(request.url).pathname);
        return Response.json({ pid: process.pid, version: TESTED_OPENCODE_VERSION });
      },
    }),
  );
  await mkdir(join(root, "state/opencode"), { recursive: true });
  const file = join(root, "state/opencode/service.json");
  const origin = server.url.origin;
  const port = server.port;
  const registrations = [
    // Not named as loopback, though it reaches this listener on this machine.
    `http://0.0.0.0:${port}`,
    `http://localhost.example.test:${port}`,
    `https://127.0.0.1:${port}`,
    `http://user@127.0.0.1:${port}`,
    `http://:secret@127.0.0.1:${port}`,
    `${origin}/proxy`,
    `${origin}/?next=elsewhere`,
    `${origin}/#fragment`,
  ];
  for (const url of registrations) {
    await writeFile(
      file,
      JSON.stringify({
        id: "fixture",
        pid: process.pid,
        version: TESTED_OPENCODE_VERSION,
        url,
        password: "fixture-password",
      }),
      { mode: 0o600 },
    );
    const connection = new OpenCodeConnection(
      openCodeConnection({ mode: "external", passwordSource: "native" }, openCodeEnvironment(root)),
    );
    await expect(connection.endpoint(), url).rejects.toMatchObject({
      code: "opencode_unavailable",
    });
  }
  expect(requests).toEqual([]);

  // The same registration naming the bare loopback origin is accepted.
  await writeFile(
    file,
    JSON.stringify({
      id: "fixture",
      pid: process.pid,
      version: TESTED_OPENCODE_VERSION,
      url: origin,
      password: "fixture-password",
    }),
    { mode: 0o600 },
  );
  const accepted = new OpenCodeConnection(
    openCodeConnection({ mode: "external", passwordSource: "native" }, openCodeEnvironment(root)),
  );
  expect((await accepted.endpoint()).url).toBe(origin);
});

test("a changed native credential invalidates the cached instance version", async () => {
  const root = await mkdtemp(join(tmpdir(), "hoorse-native-version-"));
  using _removal = removeAfter(root);
  let password = "first-fixture";
  let version = TESTED_OPENCODE_VERSION;
  let reads = 0;
  await using server = stopping(
    Bun.serve({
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
    }),
  );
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
  connection.forget(); // The event stream dropped.
  await expect(connection.requireTestedVersion(await connection.endpoint())).rejects.toMatchObject({
    code: "version_mismatch",
  });
  expect(reads).toBe(2);
});

test("a native server that stalls past the proof's 2 s window is proven on the next attempt", async () => {
  const root = await mkdtemp(join(tmpdir(), "hoorse-native-stall-"));
  using _removal = removeAfter(root);
  let requests = 0;
  await using server = stopping(
    Bun.serve({
      development: true,
      hostname: "127.0.0.1",
      port: 0,
      async fetch() {
        // The first health request meets a blocked server, as on a host under CI load (19:51 on
        // 11-12: calls already in flight waited 5 s and succeeded while new ones failed at 2 s).
        if (++requests === 1) await Bun.sleep(2_400);
        return Response.json({ pid: process.pid, version: TESTED_OPENCODE_VERSION });
      },
    }),
  );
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
}, 15_000);

/** A stand-in OpenCode process: it answers only its own password and notes every one it is sent. */
function standIn(pid: number, password: string, port = 0) {
  const sent: (string | null)[] = [];
  const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`;
  let cutBodies = false;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port,
    idleTimeout: 0,
    fetch(request) {
      sent.push(request.headers.get("authorization"));
      if (request.headers.get("authorization") !== authorization)
        return new Response(null, { status: 401 });
      const { pathname } = new URL(request.url);
      if (pathname === "/api/info") return Response.json({ pid, version: TESTED_OPENCODE_VERSION });
      if (pathname !== "/api/event" && !cutBodies) return Response.json({ data: { by: password } });
      // An open reply: the event stream, or a call whose process dies before its body is complete.
      const first =
        pathname === "/api/event" ? 'data: {"type":"server.connected","data":{}}\n\n' : "{";
      return new Response(
        new ReadableStream({ start: (stream) => stream.enqueue(Buffer.from(first)) }),
        {
          headers: {
            "content-type": pathname === "/api/event" ? "text/event-stream" : "application/json",
          },
        },
      );
    },
  });
  return {
    port: server.port!,
    sent,
    authorization,
    registration: {
      id: password,
      pid,
      version: TESTED_OPENCODE_VERSION,
      url: server.url.origin,
      password,
    },
    leaveBodiesOpen: () => (cutBodies = true),
    stop: () => server.stop(true),
  };
}

/** A connection that has proven a stand-in OpenCode, with no event stream to notice that it went away. */
async function provenConnection(mode: "external" | "shared") {
  const root = await mkdtemp(join(tmpdir(), "hoorse-native-proven-"));
  const running = Bun.spawn(["/bin/sleep", "60"]);
  const first = standIn(running.pid, "first-password");
  const file = join(root, "state/opencode/service.json");
  await mkdir(join(root, "state/opencode"), { recursive: true });
  const register = (record: object) => writeFile(file, JSON.stringify(record), { mode: 0o600 });
  await register(first.registration);
  const connection = new OpenCodeConnection(
    openCodeConnection(
      mode === "external" ? { mode, passwordSource: "native" } : {},
      openCodeEnvironment(root),
    ),
  );
  const exit = async () => {
    running.kill("SIGKILL");
    await running.exited;
    await first.stop();
  };
  return {
    first,
    register,
    connection,
    endpoint: await connection.endpoint(),
    exit,
    close: async () => {
      await exit();
      await rm(root, { recursive: true, force: true });
    },
  };
}

test.each(["external", "shared"] as const)(
  "%s: a process that takes the port as OpenCode is killed is sent no password",
  async (mode) => {
    await using fixture = closing(await provenConnection(mode));
    const { connection, endpoint, first } = fixture;
    await fixture.exit();
    // It would answer anyone, so only the missing process gives it away.
    const sent: (string | null)[] = [];
    await using _other = stopping(
      Bun.serve({
        hostname: "127.0.0.1",
        port: first.port,
        fetch(request) {
          sent.push(request.headers.get("authorization"));
          return Response.json({ data: {} });
        },
      }),
    );
    const refused = { code: "opencode_unavailable" };
    const signal = AbortSignal.timeout(2_000);
    await expect(connection.fetch(endpoint, "/api/session", { signal })).rejects.toMatchObject(
      refused,
    );
    await expect(connection.endpoint()).rejects.toMatchObject(refused);
    expect(sent).toEqual([]);
  },
);

test.each(["external", "shared"] as const)(
  "%s: a rewritten registration is used at once, though the old service still answers",
  async (mode) => {
    await using fixture = closing(await provenConnection(mode));
    const { connection, endpoint, first } = fixture;
    await using next = stopping(standIn(process.pid, "second-password"));
    const before = first.sent.length;
    await fixture.register(next.registration);
    const signal = AbortSignal.timeout(2_000);
    await expect(connection.fetch(endpoint, "/api/session", { signal })).rejects.toMatchObject({
      code: "opencode_unavailable",
    });
    const current = await connection.endpoint();
    const reply = await connection.fetch(current, "/api/session", { signal });
    expect(await reply.json()).toEqual({ data: { by: "second-password" } });
    expect(first.sent).toHaveLength(before);
    // An unchanged file keeps its proof: two calls, one more request each, and no other probe.
    const proven = next.sent.length;
    await connection.fetch(await connection.endpoint(), "/api/session", { signal });
    expect(next.sent).toHaveLength(proven + 1);
  },
);

/** A daemon's bridge over a native registration, with the event stream that notices OpenCode going away. */
async function nativeBridge(mode: "external" | "shared") {
  const root = await mkdtemp(join(tmpdir(), "hoorse-native-replaced-"));
  await mkdir(join(root, "state/opencode"), { recursive: true });
  const running = Bun.spawn(["/bin/sleep", "60"]);
  const first = standIn(running.pid, "first-password");
  const register = (record: object) =>
    writeFile(join(root, "state/opencode/service.json"), JSON.stringify(record), { mode: 0o600 });
  await register(first.registration);
  const bridge = new OpenCodeBridge(
    openCodeConnection(
      mode === "external" ? { mode, passwordSource: "native" } : {},
      openCodeEnvironment(root),
    ),
  );
  let connections = 0;
  bridge.observeEvents((event) => {
    if (event.type === "server.connected") connections++;
  });
  const gaps: string[] = [];
  await bridge.handle({
    connectionID: "app",
    permissions: ["daemon.read", "session.read"],
    message: {
      type: "opencode.events.subscribe.request",
      requestId: "app",
      discovery: true,
      folders: [],
      sessions: [],
    },
    send: (message) => {
      if (message.type === "opencode.events.gap") gaps.push(message.payload.reason);
    },
  });
  const read = async () => {
    const { payload } = await bridge.call(["session.read"], {
      type: "opencode.call.request",
      requestId: "read",
      method: "GET",
      path: "/api/session/active",
    });
    return payload.error?.code ?? payload.body;
  };
  await waitFor(() => expect(connections).toBe(1));
  expect(await read()).toEqual({ encoding: "json", data: { data: { by: "first-password" } } });
  return {
    first,
    register,
    read,
    connected: (count: number) =>
      waitFor(() => expect(connections).toBe(count), { timeout: 10_000 }),
    dropped: () => waitFor(() => expect(gaps).toContain("upstream_down")),
    exit: async () => {
      running.kill("SIGKILL");
      await running.exited;
      await first.stop();
    },
    close: async () => {
      running.kill("SIGKILL");
      await bridge.close();
      await first.stop();
      await rm(root, { recursive: true, force: true });
    },
  };
}

test.each(["external", "shared"] as const)(
  "%s: another process on OpenCode's port is never sent its password",
  async (mode) => {
    await using daemon = closing(await nativeBridge(mode));
    await daemon.exit();
    await daemon.dropped();
    await using other = stopping(standIn(process.pid, "someone-else", daemon.first.port));
    for (let call = 0; call < 3; call++) expect(await daemon.read()).toBe("opencode_unavailable");
    await Bun.sleep(1_200); // The event stream tries again on its own.
    expect(other.sent).toEqual([]);
  },
);

test.each(["external", "shared"] as const)(
  "%s: a registration rewritten with a new port and password is used once the old service is gone",
  async (mode) => {
    await using daemon = closing(await nativeBridge(mode));
    await using next = stopping(standIn(process.pid, "second-password"));
    await daemon.register(next.registration);
    await daemon.exit();
    await daemon.dropped();
    expect(await daemon.read()).toEqual({
      encoding: "json",
      data: { data: { by: "second-password" } },
    });
    await daemon.connected(2);
    expect(new Set(next.sent)).toEqual(new Set([next.authorization]));
    expect(new Set(daemon.first.sent)).toEqual(new Set([daemon.first.authorization]));
  },
);

test.each(["external", "shared"] as const)(
  "%s: OpenCode restarting in the middle of a call fails that call and serves the next",
  async (mode) => {
    await using daemon = closing(await nativeBridge(mode));
    daemon.first.leaveBodiesOpen();
    const before = daemon.first.sent.length;
    const cut = daemon.read();
    await waitFor(() => expect(daemon.first.sent.length).toBeGreaterThan(before));
    await daemon.exit();
    await using next = stopping(standIn(process.pid, "second-password", daemon.first.port));
    await daemon.register(next.registration);
    expect(await cut).toBeString();
    expect(await daemon.read()).toEqual({
      encoding: "json",
      data: { data: { by: "second-password" } },
    });
    await daemon.connected(2);
    expect(new Set(next.sent)).toEqual(new Set([next.authorization]));
  },
  15_000,
);
