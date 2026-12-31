// Signed-in devices: a native Trustme app signs in once, through Cloudflare Access in its web view (device-access.ts),
// and from then on connects with its own device token as that person. <root>/daemon/devices.json keeps only each
// token's SHA-256, with its person, name and platform.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isRecord } from "../opencode-plugin/src/record";
import { writeJson } from "./agent-settings-files";

const NAME_MAX = 60;
const PLATFORMS = new Set(["macos", "ios", "android", "web", "windows", "linux"]);
/** How often a device's last-seen time is written back (it is read on every connect). */
const SEEN_WRITE_MS = 60 * 60_000;

/**
 * The encrypted WebSocket a native Trustme app reaches without the tunnel's Access login, on every hostname. It admits a
 * device token and nothing else (extension.ts).
 */
export const DEVICE_WS_PATH = "/trustme/device/ws";

export interface DeviceRecord {
  id: string;
  person: string;
  name: string;
  platform: string;
  /** SHA-256 of the token, hex. */
  tokenHash: string;
  createdAt: number;
  lastSeenAt?: number;
}

export interface DeviceView {
  id: string;
  name: string;
  platform: string;
  createdAt: number;
  lastSeenAt?: number;
  /** The device asking. */
  current: boolean;
}

/** A device's connections act as this principal; its person comes from devices.json. */
export const DEVICE_PRINCIPAL = "device:";

export class DeviceError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 = 400,
  ) {
    super(message);
  }
}

function isDeviceRecord(row: unknown): row is DeviceRecord {
  return (
    isRecord(row) &&
    typeof row.id === "string" &&
    typeof row.person === "string" &&
    typeof row.name === "string" &&
    typeof row.platform === "string" &&
    typeof row.tokenHash === "string" &&
    typeof row.createdAt === "number" &&
    (row.lastSeenAt === undefined || typeof row.lastSeenAt === "number")
  );
}

function hash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function view(record: DeviceRecord, current: string | undefined): DeviceView {
  return {
    id: record.id,
    name: record.name,
    platform: record.platform,
    createdAt: record.createdAt,
    ...(record.lastSeenAt ? { lastSeenAt: record.lastSeenAt } : {}),
    current: record.id === current,
  };
}

export class Devices {
  readonly file: string;
  private records: DeviceRecord[] | undefined;
  private readonly lastWritten = new Map<string, number>();

  constructor(
    root: string,
    private readonly now: () => number = Date.now,
  ) {
    this.file = join(root, "daemon", "devices.json");
  }

  private load(): DeviceRecord[] {
    if (this.records) return this.records;
    if (!existsSync(this.file)) return (this.records = []);
    const parsed: unknown = JSON.parse(readFileSync(this.file, "utf8"));
    this.records =
      isRecord(parsed) && Array.isArray(parsed.devices)
        ? parsed.devices.filter(isDeviceRecord)
        : [];
    return this.records;
  }

  private save(next: DeviceRecord[]) {
    writeJson(this.file, { devices: next });
    this.records = next;
  }

  /**
   * A device token for `person`, who proved who they are another way (an Access sign-in in the app's web view).
   * `input` may name the device and its platform.
   */
  issue(person: string, input: unknown): { token: string; deviceId: string } {
    const body: Record<string, unknown> = isRecord(input) ? input : {};
    const name =
      typeof body.name === "string" && body.name.trim()
        ? body.name.trim().slice(0, NAME_MAX)
        : "Device";
    const platform =
      typeof body.platform === "string" && PLATFORMS.has(body.platform) ? body.platform : "unknown";
    const token = randomBytes(32).toString("base64url");
    const record: DeviceRecord = {
      id: randomUUID(),
      person,
      name,
      platform,
      tokenHash: hash(token),
      createdAt: this.now(),
    };
    this.save([...this.load(), record]);
    return { token, deviceId: record.id };
  }

  /** The device a token belongs to, or undefined. Notes when it was last seen. */
  authenticate(token: unknown): DeviceRecord | undefined {
    if (typeof token !== "string" || token.length < 32 || token.length > 128) return undefined;
    const wanted = Buffer.from(hash(token), "hex");
    const record = this.load().find((candidate) =>
      timingSafeEqual(Buffer.from(candidate.tokenHash, "hex"), wanted),
    );
    if (!record) return undefined;
    const now = this.now();
    const written = this.lastWritten.get(record.id);
    if (written === undefined || now - written >= SEEN_WRITE_MS) {
      this.lastWritten.set(record.id, now);
      record.lastSeenAt = now;
      this.save([...this.load()]);
    }
    return record;
  }

  byId(id: string): DeviceRecord | undefined {
    return this.load().find((record) => record.id === id);
  }

  /** `person`'s devices; `current` marks the one asking. */
  list(person: string, current?: string): DeviceView[] {
    return this.load()
      .filter((record) => record.person === person)
      .map((record) => view(record, current));
  }

  /** Signs one of `person`'s devices out: its token stops working at once. Returns its id. */
  revoke(person: string, input: unknown): string {
    const id = isRecord(input) ? input.id : undefined;
    if (typeof id !== "string") throw new DeviceError("id is required");
    const records = this.load();
    const record = records.find((candidate) => candidate.id === id);
    if (!record || record.person !== person) throw new DeviceError("No such device");
    this.save(records.filter((candidate) => candidate.id !== id));
    return id;
  }
}
