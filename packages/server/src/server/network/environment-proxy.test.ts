import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createServer, type Server } from "node:http";
import { once } from "node:events";
import { afterEach, expect, test } from "bun:test";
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

test("a scheme-less proxy hostname is parsed without a network dial", async () => {
  const recorder = await proxy();
  const address = new URL(recorder.url);
  initializeEnvironmentProxy({ https_proxy: `localhost:${address.port}` });
  expect(proxyForUrl("https://vendor.invalid")).toBe(`http://localhost:${address.port}/`);
});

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

test("accepts a scheme-less corporate proxy hostname", () => {
  expect(initializeEnvironmentProxy({ https_proxy: "proxy.corp:8080" })).toEqual([]);
  expect(proxyForUrl("https://vendor.invalid")).toBe("http://proxy.corp:8080/");
});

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
