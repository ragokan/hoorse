import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createServer, type Server } from "node:http";
import { once } from "node:events";
import { afterEach, describe, expect, test } from "bun:test";
import { initializeEnvironmentProxy, proxyForUrl } from "./environment-proxy.js";
import { startRecordingProxy, type RecordingProxy } from "../test-utils/recording-proxy.js";
import { startDaemonProcess, type RunningDaemonProcess } from "../test-utils/daemon-process.js";

const servers: Server[] = [];
const recorders: RecordingProxy[] = [];
afterEach(async () => {
  initializeEnvironmentProxy({});
  await Promise.all(recorders.splice(0).map((recorder) => recorder.stop()));
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    ),
  );
});
async function listen(server: Server) {
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing address");
  return `127.0.0.1:${address.port}`;
}
async function proxy() {
  const recorder = await startRecordingProxy();
  recorders.push(recorder);
  return recorder;
}
async function directServer() {
  const server = Bun.serve({
    development: true,
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      return new Response("direct");
    },
  });
  return { address: `127.0.0.1:${server.port}`, stop: () => server.stop(true) };
}

test("loopback fetch bypasses HTTP_PROXY with empty NO_PROXY", async () => {
  const recorder = await proxy();
  initializeEnvironmentProxy({ HTTP_PROXY: recorder.url, NO_PROXY: "" });
  const server = await directServer();
  try {
    expect(await (await fetch(`http://${server.address}`)).text()).toBe("direct");
  } finally {
    server.stop();
  }
  for (const host of ["localhost", "127.0.0.1", "127.8.0.1", "[::1]", "[::ffff:127.0.0.1]"])
    expect(proxyForUrl(`http://${host}:1234`)).toBeUndefined();
  expect(recorder.tunnels).toEqual([]);
});

test("Tailscale addresses bypass the proxy", async () => {
  const recorder = await proxy();
  initializeEnvironmentProxy({ HTTPS_PROXY: recorder.url, HTTP_PROXY: recorder.url });
  for (const url of [
    "http://100.64.0.10:3737/",
    "https://100.64.0.1/",
    "http://100.127.255.254/",
    "http://[fd7a:115c:a1e0::3238:e073]:3737/",
  ])
    expect(proxyForUrl(url)).toBeUndefined();
  expect(proxyForUrl("http://100.128.0.1:3737/")).toBe(`${recorder.url}/`);
  expect(proxyForUrl("http://10.0.0.4:3737/")).toBe(`${recorder.url}/`);
});

test("fetch sends non-loopback traffic through CONNECT", async () => {
  const recorder = await proxy();
  initializeEnvironmentProxy({ http_proxy: recorder.url });
  await expect(
    fetch("https://vendor.invalid/", { signal: AbortSignal.timeout(500) }),
  ).rejects.toThrow();
  expect(recorder.tunnels).toContain("vendor.invalid:443");
});

test("NO_PROXY and absent variables keep matching traffic direct", async () => {
  const recorder = await proxy();
  initializeEnvironmentProxy({
    HTTPS_PROXY: recorder.url,
    NO_PROXY: "vendor.invalid,.example.invalid:443,10.1.0.0/16",
  });
  expect(proxyForUrl("https://vendor.invalid")).toBeUndefined();
  await expect(
    fetch("https://vendor.invalid/", { signal: AbortSignal.timeout(500) }),
  ).rejects.toThrow();
  expect(proxyForUrl("https://sub.example.invalid")).toBeUndefined();
  expect(proxyForUrl("https://example.invalid:444")).toBeDefined();
  expect(proxyForUrl("https://10.1.2.3")).toBeUndefined();
  expect(proxyForUrl("https://10.2.0.1")).toBeDefined();
  initializeEnvironmentProxy({ HTTPS_PROXY: recorder.url, NO_PROXY: "0.0.4" });
  expect(proxyForUrl("https://10.0.0.4")).toBeDefined();
  initializeEnvironmentProxy({ HTTP_PROXY: recorder.url, no_proxy: "*" });
  expect(proxyForUrl("http://vendor.invalid")).toBeUndefined();
  initializeEnvironmentProxy({});
  expect(proxyForUrl("https://vendor.invalid")).toBeUndefined();
  const server = await directServer();
  try {
    expect(await (await fetch(`http://${server.address}`)).text()).toBe("direct");
  } finally {
    server.stop();
  }
  expect(recorder.tunnels).toEqual([]);
});

test("scheme-less 127.0.0.1 proxy works for fetch", async () => {
  const recorder = await proxy();
  const address = new URL(recorder.url);
  initializeEnvironmentProxy({ https_proxy: `127.0.0.1:${address.port}` });
  await expect(
    fetch("https://vendor.invalid", { signal: AbortSignal.timeout(500) }),
  ).rejects.toThrow();
  expect(recorder.tunnels).toEqual(["vendor.invalid:443"]);
});

test.each(["localhost:3128", "proxy.corp:8080"])(
  "a scheme-less proxy hostname %s is parsed without a network dial",
  (value) => {
    expect(initializeEnvironmentProxy({ https_proxy: value })).toEqual([]);
    expect(proxyForUrl("https://vendor.invalid")).toBe(`http://${value}/`);
  },
);

test.each([
  "http://[",
  "http://user%zz:secret@proxy.corp",
  "socks5://127.0.0.1:7890",
  "ftp://proxy.corp:8080",
])("ignores invalid or unsupported proxy %s without stopping startup", async (value) => {
  const recorder = await proxy();
  expect(initializeEnvironmentProxy({ HTTP_PROXY: recorder.url, https_proxy: value })).toEqual([
    "https_proxy",
  ]);
  expect(proxyForUrl("https://vendor.invalid")).toBeDefined();
  await expect(
    fetch("https://vendor.invalid", { signal: AbortSignal.timeout(500) }),
  ).rejects.toThrow();
  expect(recorder.tunnels).toEqual(["vendor.invalid:443"]);
});

test("daemon starts with an ignored proxy and writes one redacted warning to daemon.log", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "daemon-invalid-proxy-"));
  const env: NodeJS.ProcessEnv = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) =>
        !["http_proxy", "https_proxy", "no_proxy"].includes(key.toLowerCase()) &&
        !key.startsWith("HOORSE") &&
        !key.startsWith("CLAUDE_"),
    ),
  );
  let daemon: RunningDaemonProcess | undefined;
  try {
    daemon = await startDaemonProcess({
      ...env,
      HOORSE_HOME: home,
      HOORSE_LISTEN: "127.0.0.1:0",
      https_proxy: "socks5://private:secret@127.0.0.1:7890",
    });
    const log = await readFile(path.join(home, "daemon.log"), "utf8");
    const warnings = log
      .split("\n")
      .filter((line) => line.includes("Ignoring invalid or unsupported HTTP proxy variable"));
    expect(warnings).toHaveLength(1);
    expect(JSON.parse(warnings[0]!).variable).toBe("https_proxy");
    expect(warnings[0]).not.toContain("secret");
  } finally {
    await daemon?.stop();
    await rm(home, { recursive: true, force: true });
  }
}, 60_000);

test("an ignored lowercase variable falls back to the uppercase variable", async () => {
  const recorder = await proxy();
  expect(
    initializeEnvironmentProxy({
      https_proxy: "socks5://proxy.invalid",
      HTTPS_PROXY: recorder.url,
    }),
  ).toEqual(["https_proxy"]);
  await expect(
    fetch("https://vendor.invalid", { signal: AbortSignal.timeout(500) }),
  ).rejects.toThrow();
  expect(recorder.tunnels).toEqual(["vendor.invalid:443"]);
});

test("case-insensitive environment access reports a variable only once", () => {
  const env = new Proxy(
    { https_proxy: "socks5://127.0.0.1:7890" },
    {
      get(target, key) {
        return Reflect.get(target, typeof key === "string" ? key.toLowerCase() : key);
      },
    },
  );
  expect(initializeEnvironmentProxy(env)).toEqual(["https_proxy"]);
});

test.each(["corp.internal,*", "vendor.invalid:0443"])(
  "fetch follows NO_PROXY=%s",
  async (noProxy) => {
    const recorder = await proxy();
    initializeEnvironmentProxy({ HTTPS_PROXY: recorder.url, NO_PROXY: noProxy });
    expect(proxyForUrl("https://vendor.invalid")).toBeUndefined();
    await expect(
      fetch("https://vendor.invalid", { signal: AbortSignal.timeout(500) }),
    ).rejects.toThrow();
    expect(recorder.tunnels).toEqual([]);
  },
);

test("mixed-case names do not override standard proxy names", async () => {
  const recorder = await proxy();
  initializeEnvironmentProxy({
    Https_Proxy: recorder.url,
    HTTPS_PROXY: recorder.url,
    No_Proxy: "*",
  });
  expect(proxyForUrl("https://vendor.invalid")).toBeDefined();
  await expect(
    fetch("https://vendor.invalid", { signal: AbortSignal.timeout(500) }),
  ).rejects.toThrow();
  expect(recorder.tunnels).toEqual(["vendor.invalid:443"]);
});

test("an explicit fetch proxy option wins over the policy", async () => {
  const recorder = await proxy();
  initializeEnvironmentProxy({});
  const response = await fetch("http://vendor.invalid/", {
    proxy: recorder.url,
    signal: AbortSignal.timeout(3000),
  });
  expect(response.status).toBe(502);
  expect(recorder.tunnels).toEqual(["http://vendor.invalid/"]);
});

test("HTTP_PROXY credentials go to the proxy for a plain-http origin", async () => {
  const requests: Array<{ url?: string; authorization?: string }> = [];
  const server = createServer((request, response) => {
    requests.push({ url: request.url, authorization: request.headers["proxy-authorization"] });
    response.end("through proxy");
  });
  initializeEnvironmentProxy({ HTTP_PROXY: `http://user:@${await listen(server)}` });
  const response = await fetch("http://vendor.invalid/path", { signal: AbortSignal.timeout(3000) });
  expect(await response.text()).toBe("through proxy");
  expect(requests).toEqual([
    {
      url: "http://vendor.invalid/path",
      authorization: `Basic ${Buffer.from("user:").toString("base64")}`,
    },
  ]);
});

test.each(["user:@", ":secret@", "user:secret@"])(
  "fetch authenticates proxy credentials %s",
  async (credentials) => {
    const authorizations: (string | undefined)[] = [];
    const server = createServer();
    server.on("connect", (request, socket) => {
      authorizations.push(request.headers["proxy-authorization"]);
      socket.end("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n");
    });
    initializeEnvironmentProxy({ HTTPS_PROXY: `http://${credentials}${await listen(server)}` });
    await expect(
      fetch("https://vendor.invalid", { signal: AbortSignal.timeout(500) }),
    ).rejects.toThrow();
    const expected = `Basic ${Buffer.from(credentials.slice(0, -1)).toString("base64")}`;
    expect(authorizations).toEqual([expected]);
  },
);

// ---- Routing as the daemon sees it: real fetches against two recording proxies -----------------
// The variables are set in process.env, which both this module and Bun's own fetch read, so these
// rows judge the policy whoever applies it. A row names its proxies A and B; "direct" means
// neither proxy saw the request.

const PROXY_NAME = /^(https?|all|no)_proxy$/i;

/** Sets exactly `env`'s proxy variables in process.env for `run`, then puts the previous ones back. */
async function withProxyEnvironment<T>(env: Record<string, string>, run: () => Promise<T>) {
  const saved = Object.entries(process.env).filter(([key]) => PROXY_NAME.test(key));
  for (const [key] of saved) delete process.env[key];
  Object.assign(process.env, env);
  try {
    return await run();
  } finally {
    for (const key of Object.keys(process.env)) if (PROXY_NAME.test(key)) delete process.env[key];
    Object.assign(process.env, Object.fromEntries(saved));
    initializeEnvironmentProxy({});
  }
}

/** Which recording proxy a fetch of `url` went through, or "direct". */
async function route(url: string, a: RecordingProxy, b: RecordingProxy) {
  const before = [a.tunnels.length, b.tunnels.length];
  // Nothing answers a direct request here; only who was asked matters.
  await fetch(url, { signal: AbortSignal.timeout(250) })
    .then((response) => response.arrayBuffer())
    .catch(() => undefined);
  if (a.tunnels.length > before[0]!) return "A";
  if (b.tunnels.length > before[1]!) return "B";
  return "direct";
}

type Row = [env: Record<string, string>, url: string, expected: "A" | "B" | "direct"];
const PROXIED = { HTTP_PROXY: "A", HTTPS_PROXY: "A" };

const ROWS: Row[] = [
  // Local and Tailscale traffic stays direct with an empty NO_PROXY.
  [PROXIED, "http://localhost:1/", "direct"],
  [PROXIED, "http://app.localhost:1/", "direct"],
  [PROXIED, "http://127.0.0.1:1/", "direct"],
  [PROXIED, "http://127.8.0.1:1/", "direct"],
  [PROXIED, "http://[::1]:1/", "direct"],
  [PROXIED, "http://[::ffff:127.0.0.1]:1/", "direct"],
  [PROXIED, "http://100.64.0.10:3737/", "direct"],
  [PROXIED, "https://100.127.255.254/", "direct"],
  [PROXIED, "http://[fd7a:115c:a1e0::3238:e073]:3737/", "direct"],
  // Everything else goes through the proxy, private ranges included.
  [PROXIED, "http://100.128.0.1:3737/", "A"],
  [PROXIED, "http://10.0.0.4:3737/", "A"],
  [PROXIED, "http://172.16.0.1/", "A"],
  [PROXIED, "http://192.168.77.7:3737/", "A"],
  [PROXIED, "http://[2001:db8::1]:1/", "A"],
  [PROXIED, "https://vendor.invalid/", "A"],
  // NO_PROXY: names, suffixes, ports, ranges and "*".
  [{ ...PROXIED, NO_PROXY: "*.corp" }, "http://a.corp/", "direct"],
  [{ ...PROXIED, NO_PROXY: "*.corp" }, "http://corp/", "direct"],
  [{ ...PROXIED, NO_PROXY: ".corp" }, "http://corp/", "direct"],
  [{ ...PROXIED, NO_PROXY: "corp" }, "http://a.b.corp/", "direct"],
  [{ ...PROXIED, NO_PROXY: "VENDOR.INVALID" }, "https://vendor.invalid/", "direct"],
  [{ ...PROXIED, NO_PROXY: ".example.invalid:443" }, "https://sub.example.invalid/", "direct"],
  [{ ...PROXIED, NO_PROXY: ".example.invalid:443" }, "https://example.invalid:444/", "A"],
  [{ ...PROXIED, NO_PROXY: "vendor.invalid:0443" }, "https://vendor.invalid/", "direct"],
  [{ ...PROXIED, NO_PROXY: "10.1.0.0/16" }, "https://10.1.2.3/", "direct"],
  [{ ...PROXIED, NO_PROXY: "10.1.0.0/16" }, "https://10.2.0.1/", "A"],
  [{ ...PROXIED, NO_PROXY: "0.0.4" }, "https://10.0.0.4/", "A"],
  [{ ...PROXIED, NO_PROXY: "fd00::/8" }, "http://[fd12::1]:1/", "direct"],
  [{ ...PROXIED, NO_PROXY: "2001:db8::1" }, "http://[2001:db8::1]:1/", "direct"],
  [{ ...PROXIED, NO_PROXY: "corp.internal *" }, "https://vendor.invalid/", "direct"],
  [{ ...PROXIED, no_proxy: "*" }, "https://vendor.invalid/", "direct"],
  [{ ...PROXIED, No_Proxy: "*" }, "https://vendor.invalid/", "A"],
  [{ ...PROXIED, no_proxy: "vendor.invalid", NO_PROXY: "" }, "https://vendor.invalid/", "direct"],
  // Bun's fetch applies NO_PROXY even to a request that names its proxy, and skips an empty no_proxy.
  [{ ...PROXIED, no_proxy: "", NO_PROXY: "vendor.invalid" }, "https://vendor.invalid/", "direct"],
  // The proxy variables: the scheme's own, lowercase first.
  [{ HTTP_PROXY: "A" }, "http://vendor.invalid/", "A"],
  [{ http_proxy: "A", HTTP_PROXY: "B" }, "http://vendor.invalid/", "A"],
  [{ HTTPS_PROXY: "A" }, "https://vendor.invalid/", "A"],
  [{ https_proxy: "A", HTTPS_PROXY: "B" }, "https://vendor.invalid/", "A"],
  [{ https_proxy: "", HTTPS_PROXY: "B" }, "https://vendor.invalid/", "B"],
  [{ HTTPS_PROXY: "A" }, "http://vendor.invalid/", "direct"],
  [{ HTTP_PROXY: "A" }, "https://vendor.invalid/", "A"],
  [{ HTTP_PROXY: "A", HTTPS_PROXY: "B" }, "https://vendor.invalid/", "B"],
  [{ Https_Proxy: "A" }, "https://vendor.invalid/", "direct"],
  [{ https_proxy: "127.0.0.1:A_PORT" }, "https://vendor.invalid/", "A"],
  // ALL_PROXY.
  [{ ALL_PROXY: "A" }, "https://vendor.invalid/", "direct"],
  [{ all_proxy: "A" }, "http://vendor.invalid/", "direct"],
  [{ HTTPS_PROXY: "A", ALL_PROXY: "B" }, "https://vendor.invalid/", "A"],
  [{ ALL_PROXY: "A", NO_PROXY: "vendor.invalid" }, "https://vendor.invalid/", "direct"],
  [{ ALL_PROXY: "A" }, "http://127.0.0.1:1/", "direct"],
  // Invalid or unsupported values are ignored, and the next variable applies.
  [{ HTTPS_PROXY: "socks5://127.0.0.1:7890" }, "https://vendor.invalid/", "direct"],
  [{ https_proxy: "socks5://127.0.0.1:7890", HTTPS_PROXY: "A" }, "https://vendor.invalid/", "A"],
  [{ HTTP_PROXY: "A", https_proxy: "ftp://proxy.corp:8080" }, "https://vendor.invalid/", "A"],
  [{ HTTPS_PROXY: "http://[" }, "https://vendor.invalid/", "direct"],
  [{ HTTPS_PROXY: "http://user%zz:secret@127.0.0.1:A_PORT" }, "https://vendor.invalid/", "direct"],
  [{ ALL_PROXY: "socks5://127.0.0.1:7890" }, "https://vendor.invalid/", "direct"],
  [{ HTTPS_PROXY: "A", ALL_PROXY: "socks5://127.0.0.1:7890" }, "https://vendor.invalid/", "A"],
];

describe("routing", () => {
  test.each(ROWS)("%j: %s goes %s", async (env, url, expected) => {
    const a = await proxy();
    const b = await proxy();
    const port = new URL(a.url).port;
    const names: Record<string, string> = { A: a.url, B: b.url };
    const resolved = Object.fromEntries(
      Object.entries(env).map(([key, value]) => [
        key,
        names[value] ?? value.replace("A_PORT", port),
      ]),
    );
    const actual = await withProxyEnvironment(resolved, async () => {
      initializeEnvironmentProxy();
      return route(url, a, b);
    });
    expect(actual).toBe(expected);
  });
});

test("the warnings name each ignored variable once, and only the HTTP(S) ones", async () => {
  const ignored = await withProxyEnvironment(
    {
      https_proxy: "socks5://127.0.0.1:7890",
      HTTP_PROXY: "ftp://proxy.corp",
      ALL_PROXY: "socks5://127.0.0.1:7890",
      all_proxy: "http://[",
      NO_PROXY: "[",
    },
    async () => initializeEnvironmentProxy(),
  );
  expect(ignored.toSorted()).toEqual(["HTTP_PROXY", "https_proxy"]);
});

test("children inherit the proxy variables exactly as the daemon got them", async () => {
  const env = {
    HTTP_PROXY: "http://proxy.corp:8080",
    https_proxy: "socks5://127.0.0.1:7890",
    ALL_PROXY: "socks5://127.0.0.1:7891",
    NO_PROXY: "corp.internal",
  };
  const inherited = await withProxyEnvironment(env, async () => {
    initializeEnvironmentProxy();
    // No env option: the child inherits the daemon's environment, as OpenCode, git and gh do.
    const child = Bun.spawn([process.execPath, "-e", "console.log(JSON.stringify(process.env))"], {
      stdout: "pipe",
    });
    const all = JSON.parse(await new Response(child.stdout).text()) as Record<string, string>;
    return Object.fromEntries(Object.entries(all).filter(([key]) => PROXY_NAME.test(key)));
  });
  expect(inherited).toEqual(env);
});

test("the daemon reaches a local OpenCode directly with every proxy variable set", async () => {
  const recorder = await proxy();
  const paths: string[] = [];
  const opencode = Bun.serve({
    development: true,
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      paths.push(new URL(request.url).pathname);
      return new Response(null, { status: 404 });
    },
  });
  const home = await mkdtemp(path.join(os.tmpdir(), "daemon-proxied-opencode-"));
  const env: NodeJS.ProcessEnv = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !PROXY_NAME.test(key) && !key.startsWith("HOORSE") && !key.startsWith("CLAUDE_"),
    ),
  );
  let daemon: RunningDaemonProcess | undefined;
  try {
    await writeFile(
      path.join(home, "config.json"),
      JSON.stringify({
        version: 1,
        opencode: {
          service: { mode: "external", url: `http://127.0.0.1:${opencode.port}`, password: "fake" },
        },
      }),
    );
    daemon = await startDaemonProcess({
      ...env,
      HOORSE_HOME: home,
      HOORSE_LISTEN: "127.0.0.1:0",
      HTTP_PROXY: recorder.url,
      HTTPS_PROXY: recorder.url,
      ALL_PROXY: recorder.url,
      NO_PROXY: "",
    });
    const deadline = Date.now() + 15_000;
    while (paths.length === 0 && Date.now() < deadline) await Bun.sleep(50);
    expect(paths.length).toBeGreaterThan(0);
    expect(recorder.tunnels).toEqual([]);
  } finally {
    await daemon?.stop();
    opencode.stop(true);
    await rm(home, { recursive: true, force: true });
  }
}, 60_000);
