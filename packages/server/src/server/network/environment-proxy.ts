import { BlockList, isIP } from "node:net";

// Upstream installs undici's EnvHttpProxyAgent; under Bun, fetch reads the proxy variables itself.
// Bun applies NO_PROXY to every request, even one that names its proxy, so the daemon leaves NO_PROXY
// to it. Bun also proxies loopback and Tailscale addresses, and an unsupported value (socks5://) fails
// every request. So the daemon picks each scheme's proxy once, keeps local and Tailscale hosts direct
// and names the proxy, or none, on every other request. process.env stays as it came: children
// inherit the variables unchanged.

interface ProxyEnvironment {
  httpProxy: string;
  httpsProxy: string;
}

// Local and Tailscale traffic stays direct; proxies cannot reach these addresses.
const DIRECT = new BlockList();
DIRECT.addSubnet("127.0.0.0", 8, "ipv4");
DIRECT.addAddress("::1", "ipv6");
DIRECT.addSubnet("100.64.0.0", 10, "ipv4");
DIRECT.addSubnet("fd7a:115c:a1e0::", 48, "ipv6");
let policy = readEnvironment(process.env).environment;
let fetchWrapped = false;

function readEnvironment(env: NodeJS.ProcessEnv): {
  environment: ProxyEnvironment;
  ignored: string[];
} {
  const values = new Map(Object.entries(env));
  const ignored: string[] = [];
  function proxy(variable: string, quiet = false): string | undefined {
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
      if (!quiet) ignored.push(variable);
      return undefined;
    }
  }
  // ALL_PROXY often names a SOCKS proxy for other tools (curl, git), so one the daemon can't use is
  // skipped without a warning, as Bun skips it.
  const allProxy = proxy("all_proxy", true) ?? proxy("ALL_PROXY", true) ?? "";
  const httpProxy = proxy("http_proxy") ?? proxy("HTTP_PROXY");
  return {
    environment: {
      httpProxy: httpProxy ?? allProxy,
      httpsProxy: proxy("https_proxy") ?? proxy("HTTPS_PROXY") ?? httpProxy ?? allProxy,
    },
    ignored,
  };
}

function isDirect(url: URL): boolean {
  const host = url.hostname.toLowerCase().replace(/^\[(.*)\]$/, "$1");
  const family = isIP(host);
  if (family === 0) return host === "localhost" || host.endsWith(".localhost");
  return DIRECT.check(host, family === 4 ? "ipv4" : "ipv6");
}

/** The proxy for an http(s) URL before NO_PROXY, or false to connect directly. */
function proxyFor(url: URL): string | false {
  if (isDirect(url)) return false;
  if (url.protocol === "https:") return policy.httpsProxy || false;
  if (url.protocol === "http:") return policy.httpProxy || false;
  return false;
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
export function initializeEnvironmentProxy(env: NodeJS.ProcessEnv = process.env): string[] {
  const resolved = readEnvironment(env);
  policy = resolved.environment;
  if (!fetchWrapped) {
    fetchWrapped = true;
    const native = globalThis.fetch;
    globalThis.fetch = Object.assign(
      (input: FetchInput, init?: BunFetchRequestInit) => {
        const url = requestUrl(input);
        if (!url || init?.proxy !== undefined || init?.unix !== undefined)
          return native(input, init);
        // `false` also keeps Bun from reading the variables again, so an ignored value stays unset.
        return native(input, { ...init, proxy: proxyFor(url) });
      },
      { preconnect: native.preconnect },
    );
  }
  return resolved.ignored;
}
