// trustme/install/tunnel.ts — repoint the Trustme public hostname between the old daemon
// (http://127.0.0.1:8787) and the new Trustme daemon (http://127.0.0.1:3739), and roll it back. Only
// the matching rule's service changes: every other ingress rule and originRequest (Access) is written
// back as read. The old daemon is never stopped here.
//
//   bun trustme/install/tunnel.ts (--to-daemon | --rollback) --hostname HOST [--old-url URL]
//        [--new-url URL] [--account-id ID] [--tunnel-id ID] [--token-file FILE] [--api-base URL]
//        [--skip-reachability] [--dry-run] [--json]
//
// The Cloudflare API token comes from CLOUDFLARE_API_TOKEN, or a 0600 file (--token-file, default
// ~/.trustme/cloudflare-api-token). It is never printed. Without one the script prints the exact
// dashboard steps and exits 4. The token needs "Cloudflare Tunnel: Edit" (or Cloudflare One Connectors Write).
//
// Exit codes: 0 ok, 1 failed, 2 usage, 3 refused (unexpected current route or target not reachable),
// 4 no API token (dashboard steps follow).
import { existsSync, readFileSync, statSync } from "node:fs";
import { connect } from "node:net";
import { join, resolve } from "node:path";
import {
  Args,
  EXIT_FAIL,
  EXIT_OK,
  EXIT_USAGE,
  UsageError,
  emitResult,
  errorMessage,
  expandHome,
  fail,
  homeDir,
  isRecord,
} from "./lib";

export const EXIT_REFUSED = 3;
export const EXIT_NO_TOKEN = 4;

export interface IngressRule {
  hostname?: string;
  service?: string;
  originRequest?: unknown;
  [key: string]: unknown;
}

export interface TunnelOptions {
  direction: "to-daemon" | "rollback";
  hostname: string;
  oldUrl: string;
  newUrl: string;
  accountId: string;
  tunnelId: string;
  token?: string;
  apiBase: string;
  tokenFile: string;
  skipReachability: boolean;
  dryRun: boolean;
  json?: boolean;
}

export interface TunnelResult {
  code: number;
  lines: string[];
}

const USAGE =
  "usage: bun trustme/install/tunnel.ts (--to-daemon | --rollback) --hostname HOST [--old-url URL] [--new-url URL] [--account-id ID] [--tunnel-id ID] [--token-file FILE] [--api-base URL] [--skip-reachability] [--dry-run] [--json]";

export function dashboardSteps(options: TunnelOptions, target: string): string[] {
  const tunnel = options.tunnelId || "<tunnel-id>";
  return [
    "No Cloudflare API token with tunnel-edit scope was found (CLOUDFLARE_API_TOKEN or --token-file).",
    "Do it in the dashboard instead:",
    `  1. https://one.dash.cloudflare.com/ -> Networks -> Tunnels -> ${tunnel} -> Configure.`,
    `  2. Public Hostnames -> ${options.hostname} -> Edit.`,
    `  3. Set Service -> URL to ${target} and Save (Access stays on; cloudflared reloads without a restart).`,
    "  4. Re-run the acceptance checks against the tunnel host.",
  ];
}

export function parseTunnelArgs(
  argv: string[],
  home: string,
  env: NodeJS.ProcessEnv,
): TunnelOptions {
  const args = new Args(argv, {
    values: ["hostname", "old-url", "new-url", "account-id", "tunnel-id", "token-file", "api-base"],
    switches: ["to-daemon", "rollback", "skip-reachability", "dry-run", "json"],
  });
  if (args.has("help")) throw new UsageError(USAGE);
  if (args.positionals.length) throw new UsageError(`unexpected argument ${args.positionals[0]}`);
  const toDaemon = args.has("to-daemon");
  const rollback = args.has("rollback");
  if (toDaemon === rollback) throw new UsageError("pass exactly one of --to-daemon or --rollback");
  const tokenFile = resolve(
    expandHome(args.get("token-file", join(home, ".trustme/cloudflare-api-token"))!),
  );
  let token = env.CLOUDFLARE_API_TOKEN?.trim() || undefined;
  if (!token && existsSync(tokenFile)) {
    try {
      // Refuse a group/world-readable token file rather than using it.
      if ((statSync(tokenFile).mode & 0o077) === 0)
        token = readFileSync(tokenFile, "utf8").trim() || undefined;
    } catch {
      // An unreadable token file is treated like a missing one; the dashboard steps are printed.
    }
  }
  return {
    direction: toDaemon ? "to-daemon" : "rollback",
    hostname: args.need("hostname").trim().toLowerCase(),
    oldUrl: args.get("old-url", "http://127.0.0.1:8787")!,
    newUrl: args.get("new-url", "http://127.0.0.1:3739")!,
    accountId: args.get("account-id", env.CLOUDFLARE_ACCOUNT_ID ?? "")!,
    tunnelId: args.get("tunnel-id", env.CLOUDFLARE_TUNNEL_ID ?? "")!,
    token,
    apiBase: args.get("api-base", "https://api.cloudflare.com/client/v4")!.replace(/\/$/, ""),
    tokenFile,
    skipReachability: args.has("skip-reachability"),
    dryRun: args.has("dry-run"),
    json: args.has("json"),
  };
}

export function targetUrl(options: TunnelOptions): string {
  return options.direction === "to-daemon" ? options.newUrl : options.oldUrl;
}

export function sourceUrl(options: TunnelOptions): string {
  return options.direction === "to-daemon" ? options.oldUrl : options.newUrl;
}

/** True when something accepts a TCP connection at the URL's host:port. */
export function tcpReachable(url: string, timeoutMs = 1500): Promise<boolean> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return Promise.resolve(false);
  }
  const port = Number(parsed.port || (parsed.protocol === "https:" ? 443 : 80));
  return new Promise((resolvePromise) => {
    const socket = connect({ host: parsed.hostname, port });
    const done = (value: boolean) => {
      socket.removeAllListeners();
      socket.destroy();
      resolvePromise(value);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

/** Replaces the service of the one rule for hostname; refuses when the rule is missing or unexpected. */
export function repointIngress(
  ingress: IngressRule[],
  hostname: string,
  fromUrl: string,
  toUrl: string,
): { ingress: IngressRule[]; changed: boolean } {
  const matches = ingress.filter(
    (rule) =>
      typeof rule.hostname === "string" && rule.hostname.toLowerCase() === hostname.toLowerCase(),
  );
  if (matches.length !== 1) {
    throw new Refusal(`expected exactly one ingress rule for ${hostname}, found ${matches.length}`);
  }
  const rule = matches[0];
  if (rule.service === toUrl)
    return { ingress: ingress.map((item) => ({ ...item })), changed: false };
  if (rule.service !== fromUrl) {
    throw new Refusal(
      `${hostname} currently points to ${String(rule.service)}, not ${fromUrl}; refusing to guess`,
    );
  }
  const next = ingress.map((item) =>
    typeof item.hostname === "string" && item.hostname.toLowerCase() === hostname.toLowerCase()
      ? { ...item, service: toUrl }
      : { ...item },
  );
  return { ingress: next, changed: true };
}

export class Refusal extends Error {}

function requireIds(options: TunnelOptions): void {
  if (!options.accountId || !options.tunnelId) {
    throw new UsageError(
      "--account-id and --tunnel-id (or CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_TUNNEL_ID) are required for the API",
    );
  }
}

interface ApiEnvelope {
  success?: boolean;
  result?: unknown;
  errors?: Array<{ message?: string }>;
  result_info?: unknown;
}

function envelopeOf(value: unknown): ApiEnvelope {
  if (!isRecord(value)) return {};
  const errors = Array.isArray(value.errors) ? value.errors.filter(isRecord) : [];
  return {
    ...(typeof value.success === "boolean" ? { success: value.success } : {}),
    result: value.result,
    errors: errors.map((entry) =>
      typeof entry.message === "string" ? { message: entry.message } : {},
    ),
  };
}

async function api(options: TunnelOptions, init: RequestInit): Promise<ApiEnvelope> {
  requireIds(options);
  const url = new URL(
    `${options.apiBase}/accounts/${encodeURIComponent(options.accountId)}/cfd_tunnel/${encodeURIComponent(options.tunnelId)}/configurations`,
  );
  const response = await fetch(url, {
    ...init,
    headers: { authorization: `Bearer ${options.token}`, "content-type": "application/json" },
  });
  const text = await response.text();
  let body: ApiEnvelope;
  try {
    body = envelopeOf(JSON.parse(text));
  } catch {
    throw new Error(
      `Cloudflare API ${init.method ?? "GET"} returned ${response.status} with a non-JSON body`,
    );
  }
  if (!response.ok || body.success === false) {
    const reason = (body.errors ?? [])
      .map((entry) => entry.message)
      .filter(Boolean)
      .join("; ");
    if (response.status === 401 || response.status === 403) {
      throw new TokenRefused(
        `Cloudflare API ${init.method ?? "GET"} returned ${response.status}${reason ? `: ${reason}` : ""}; the token lacks tunnel-edit access`,
      );
    }
    throw new Error(
      `Cloudflare API ${init.method ?? "GET"} returned ${response.status}${reason ? `: ${reason}` : ""}`,
    );
  }
  return body;
}

export class TokenRefused extends Error {}

function configOf(body: ApiEnvelope): Record<string, unknown> | undefined {
  return isRecord(body.result) && isRecord(body.result.config) ? body.result.config : undefined;
}

function isIngressRule(value: unknown): value is IngressRule {
  return (
    isRecord(value) &&
    (value.hostname === undefined || typeof value.hostname === "string") &&
    (value.service === undefined || typeof value.service === "string")
  );
}

export function ingressOf(body: ApiEnvelope): IngressRule[] {
  const ingress = configOf(body)?.ingress;
  if (!Array.isArray(ingress)) throw new Refusal("tunnel configuration has no ingress rules");
  // Written back as read: a rule this script can't read is refused, never dropped.
  if (!ingress.every(isIngressRule))
    throw new Refusal(
      "tunnel configuration has an ingress rule without a text hostname or service",
    );
  return ingress;
}

/** Runs the switch. Exits: 0 ok, 3 refused, 4 no token. */
export async function switchTunnel(options: TunnelOptions): Promise<TunnelResult> {
  const lines: string[] = [];
  const to = targetUrl(options);
  const from = sourceUrl(options);
  lines.push(`tunnel route ${options.hostname}: ${from} -> ${to} (${options.direction})`);

  if (!options.token) {
    lines.push(...dashboardSteps(options, to));
    return { code: EXIT_NO_TOKEN, lines };
  }

  if (!options.skipReachability) {
    const [fromUp, toUp] = await Promise.all([tcpReachable(from), tcpReachable(to)]);
    if (!fromUp) {
      lines.push(`refused: nothing is listening at ${from} (the old daemon must keep running)`);
      return { code: EXIT_REFUSED, lines };
    }
    if (!toUp) {
      lines.push(
        `refused: nothing is listening at ${to} (start the Trustme daemon and pass acceptance checks first)`,
      );
      return { code: EXIT_REFUSED, lines };
    }
    lines.push(`reachable: ${from} and ${to}`);
  }

  let before: ApiEnvelope;
  try {
    before = await api(options, { method: "GET" });
  } catch (error) {
    if (error instanceof TokenRefused) {
      lines.push(...dashboardSteps(options, to));
      lines.unshift(`refused: ${error.message}`);
      return { code: EXIT_REFUSED, lines };
    }
    throw error;
  }
  const currentIngress = ingressOf(before);
  const currentRule = currentIngress.find(
    (rule) => rule.hostname?.toLowerCase() === options.hostname.toLowerCase(),
  );
  lines.push(`before: ${options.hostname} -> ${String(currentRule?.service)}`);

  let plan: { ingress: IngressRule[]; changed: boolean };
  try {
    plan = repointIngress(currentIngress, options.hostname, from, to);
  } catch (error) {
    if (error instanceof Refusal) {
      lines.push(`refused: ${error.message}`);
      return { code: EXIT_REFUSED, lines };
    }
    throw error;
  }

  if (options.dryRun) {
    lines.push(
      plan.changed
        ? `would PUT the configuration with the one service changed to ${to}; ${currentIngress.length - 1} other rules unchanged`
        : "configuration already at the target; PUT would change nothing",
    );
    return { code: EXIT_OK, lines };
  }
  if (!plan.changed) {
    lines.push(`already at ${to}; nothing to change`);
    return { code: EXIT_OK, lines };
  }

  const body = {
    config: {
      ...configOf(before),
      ingress: plan.ingress,
    },
  };
  await api(options, { method: "PUT", body: JSON.stringify(body) });
  const after = await api(options, { method: "GET" });
  const afterIngress = ingressOf(after);
  const afterRule = afterIngress.find(
    (rule) => rule.hostname?.toLowerCase() === options.hostname.toLowerCase(),
  );
  lines.push(`after: ${options.hostname} -> ${String(afterRule?.service)}`);
  if (afterRule?.service !== to) {
    lines.push(
      `failed: the API accepted the PUT but ${options.hostname} reads back as ${String(afterRule?.service)}`,
    );
    return { code: EXIT_FAIL, lines };
  }
  const othersBefore = currentIngress.filter(
    (rule) => rule.hostname?.toLowerCase() !== options.hostname.toLowerCase(),
  );
  const othersAfter = afterIngress.filter(
    (rule) => rule.hostname?.toLowerCase() !== options.hostname.toLowerCase(),
  );
  if (JSON.stringify(othersBefore) !== JSON.stringify(othersAfter)) {
    lines.push(
      "warning: other ingress rules changed during the PUT; inspect the tunnel configuration",
    );
  }
  lines.push(`switched ${options.hostname} to ${to}`);
  return { code: EXIT_OK, lines };
}

if (import.meta.main) {
  const home = homeDir();
  try {
    const options = parseTunnelArgs(process.argv.slice(2), home, process.env);
    const result = await switchTunnel(options);
    emitResult(result, { json: options.json ?? false, dryRun: options.dryRun });
    process.exit(result.code);
  } catch (error) {
    if (error instanceof UsageError) {
      fail(error.message);
      process.exit(EXIT_USAGE);
    }
    fail(`tunnel: ${errorMessage(error)}`);
    process.exit(EXIT_FAIL);
  }
}
