// The device path (PLAN: automatic connection): what a native Trustme app reaches without the tunnel's Access login.
// POST /trustme/device/redeem { code, name, platform } → { token } signs a device in with a one-time code; the
// encrypted WebSocket at /trustme/device/ws admits a device token and nothing else (extension.ts). Both answer on the
// tunnel hostname and, for apps on the tailnet, on the daemon's own address. A redeem's answer is a token in plain
// HTTP to the daemon, so it is served only to loopback (the tunnel's connector, which adds TLS) and the tailnet.
import { DeviceError, type Devices } from "./devices";

export const DEVICE_WS_PATH = "/trustme/device/ws";
export const REDEEM_PATH = "/trustme/device/redeem";
/** A redeem body is a code, a device name and a platform. */
export const REDEEM_BODY_MAX = 1024;

function ipv4(address: string): number[] | undefined {
  const plain = address.startsWith("::ffff:") ? address.slice(7) : address;
  const parts = plain.split(".").map(Number);
  return parts.length === 4 &&
    parts.every((part) => Number.isInteger(part) && part >= 0 && part < 256)
    ? parts
    : undefined;
}

export function isLoopback(address: string | undefined): boolean {
  if (!address) return false;
  return address === "::1" || ipv4(address)?.[0] === 127;
}

/** Loopback and the tailnet (100.64.0.0/10, fd7a:115c:a1e0::/48), whose traffic is already encrypted. */
export function isPrivatePeer(address: string | undefined): boolean {
  if (!address) return false;
  if (isLoopback(address)) return true;
  const parts = ipv4(address);
  if (parts) return parts[0] === 100 && parts[1]! >= 64 && parts[1]! < 128;
  return address.toLowerCase().startsWith("fd7a:115c:a1e0:");
}

/** Who asks, for the redeem limits: through the tunnel, the client's address Cloudflare names; else the socket's. */
export function clientAddress(request: Request, peer: string | undefined): string {
  const forwarded = request.headers.get("cf-connecting-ip")?.trim();
  if (isLoopback(peer) && forwarded) return forwarded.slice(0, 64);
  return peer ?? "unknown";
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...headers },
  });
}

/** The body as text, or undefined once it passes \`max\` bytes (read no further). */
async function readLimited(request: Request, max: number): Promise<string | undefined> {
  if (Number(request.headers.get("content-length") ?? "0") > max) return undefined;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return undefined;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

export async function serveRedeem(
  request: Request,
  options: { devices: Devices; peer: string | undefined },
): Promise<Response> {
  if (!isPrivatePeer(options.peer))
    return json(403, { error: "Sign in through the Trustme address or the tailnet" });
  if (request.method !== "POST") return json(405, { error: "Use POST" }, { Allow: "POST" });
  const text = await readLimited(request, REDEEM_BODY_MAX);
  if (text === undefined) return json(413, { error: "Too large" });
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return json(400, { error: "Invalid JSON" });
  }
  try {
    const { token } = options.devices.redeem(body, clientAddress(request, options.peer));
    return json(200, { token });
  } catch (error) {
    if (error instanceof DeviceError) return json(error.status, { error: error.message });
    throw error;
  }
}
