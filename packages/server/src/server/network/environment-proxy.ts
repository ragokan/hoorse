import { BlockList, isIP } from "node:net";
import type { ProcessEnvRecord } from "../hoorse-env.js";

// Upstream installs undici's EnvHttpProxyAgent. Under Bun it doesn't apply: fetch reads the proxy
// variables itself but proxies loopback too. So the daemon resolves one policy here and names the
// proxy on every request.

interface ProxyEnvironment {
  httpProxy: string;
  httpsProxy: string;
  noProxy: string;
}

type NoProxyRule =
  | { kind: "all" }
  | { kind: "subnet"; addresses: BlockList }
  | { kind: "host"; host: string; port: number | null };

interface ProxyPolicy {
  environment: ProxyEnvironment;
  rules: NoProxyRule[];
}

// Local and Tailscale traffic stays direct; proxies cannot reach these addresses.
const DIRECT_NO_PROXY = [
  "localhost",
  "127.0.0.1",
  "::1",
  "127.0.0.0/8",
  "100.64.0.0/10",
  "fd7a:115c:a1e0::/48",
];
let policy = createPolicy(readEnvironment(process.env).environment);
let fetchWrapped = false;

function readEnvironment(env: ProcessEnvRecord): {
  environment: ProxyEnvironment;
  ignored: string[];
} {
  const values = new Map(Object.entries(env));
  const ignored: string[] = [];
  function proxy(variable: string): string | undefined {
    const value = values.get(variable);
    if (value === undefined || !value.trim()) return undefined;
    try {
      const url = new URL(value.includes("://") ? value : `http://${value}`);
      if (url.protocol !== "http:" && url.protocol !== "https:")
        throw new Error("Unsupported proxy protocol");
      decodeURIComponent(url.username);
      decodeURIComponent(url.password);
      return url.href;
    } catch {
      ignored.push(variable);
      return undefined;
    }
  }
  const httpProxy = proxy("http_proxy") ?? proxy("HTTP_PROXY") ?? "";
  return {
    environment: {
      httpProxy,
      httpsProxy: proxy("https_proxy") ?? proxy("HTTPS_PROXY") ?? httpProxy,
      noProxy: values.get("no_proxy") ?? values.get("NO_PROXY") ?? "",
    },
    ignored,
  };
}

function stripBrackets(host: string): string {
  return host.replace(/^\[(.*)\]$/, "$1");
}

function parseNoProxy(noProxy: string): NoProxyRule[] {
  const rules: NoProxyRule[] = [];
  for (const entry of [...noProxy.toLowerCase().split(/[,\s]+/), ...DIRECT_NO_PROXY]) {
    if (!entry) continue;
    if (entry === "*") {
      rules.push({ kind: "all" });
      continue;
    }
    const subnet = entry.match(/^\[?([0-9a-f:.]+)\]?\/(\d{1,3})$/);
    if (subnet) {
      const family = isIP(subnet[1]!);
      if (family === 0) continue;
      const addresses = new BlockList();
      try {
        addresses.addSubnet(subnet[1]!, Number(subnet[2]), family === 4 ? "ipv4" : "ipv6");
      } catch {
        continue;
      }
      rules.push({ kind: "subnet", addresses });
      continue;
    }
    // A bare IPv6 address has colons but no port; only `name:port` and `[v6]:port` carry one.
    const withPort = entry.match(/^(\[[^\]]+\]|[^:]+):(\d+)$/);
    const host = stripBrackets(withPort ? withPort[1]! : entry).replace(/^\*?\./, "");
    if (host) rules.push({ kind: "host", host, port: withPort ? Number(withPort[2]) : null });
  }
  return rules;
}

function createPolicy(environment: ProxyEnvironment): ProxyPolicy {
  return { environment, rules: parseNoProxy(environment.noProxy) };
}

function bypasses(url: URL, rules: NoProxyRule[]): boolean {
  const hostname = stripBrackets(url.hostname.toLowerCase());
  const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
  const family = isIP(hostname);
  return rules.some((rule) => {
    if (rule.kind === "all") return true;
    if (rule.kind === "subnet")
      return family !== 0 && rule.addresses.check(hostname, family === 4 ? "ipv4" : "ipv6");
    if (rule.port !== null && rule.port !== port) return false;
    // Only names match by suffix; 10.0.0.4 is not "under" 0.0.4.
    return hostname === rule.host || (family === 0 && hostname.endsWith(`.${rule.host}`));
  });
}

/** The proxy for an http(s) URL, or undefined to connect directly. */
export function proxyForUrl(address: string | URL): string | undefined {
  const url = typeof address === "string" ? new URL(address) : address;
  const secure = url.protocol === "https:";
  if (!secure && url.protocol !== "http:") return undefined;
  if (bypasses(url, policy.rules)) return undefined;
  const proxy = secure ? policy.environment.httpsProxy : policy.environment.httpProxy;
  return proxy || undefined;
}

type FetchInput = string | URL | Request;

function requestUrl(input: FetchInput): URL | null {
  if (input instanceof URL) return input;
  const href = typeof input === "string" ? input : input.url;
  return URL.canParse(href) ? new URL(href) : null;
}

/**
 * Install once at daemon startup: the daemon's fetch follows the policy.
 * Returns ignored variable names for logging without exposing credentials.
 */
export function initializeEnvironmentProxy(env: ProcessEnvRecord = process.env): string[] {
  const resolved = readEnvironment(env);
  policy = createPolicy(resolved.environment);
  if (!fetchWrapped) {
    fetchWrapped = true;
    const native = globalThis.fetch;
    globalThis.fetch = Object.assign(
      (input: FetchInput, init?: BunFetchRequestInit) => {
        const url = requestUrl(input);
        if (!url || init?.proxy !== undefined || init?.unix !== undefined)
          return native(input, init);
        // `false` also keeps Bun from reading the variables again, so an ignored value stays unset.
        return native(input, { ...init, proxy: proxyForUrl(url) ?? false });
      },
      { preconnect: native.preconnect },
    );
  }
  return resolved.ignored;
}
