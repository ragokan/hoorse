// Signed-in devices: a native Trustme app signs in once, through Cloudflare Access in its web view (device-access.ts) or
// with a one-time code that someone already signed in made, and from then on connects with its own device token as that
// person. <root>/daemon/devices.json keeps only each token's SHA-256, with its person, name and platform; codes live in memory.
//
// A code is 10 Crockford base32 characters (50 bits), single use, good for 10 minutes. Redeeming is the one thing a
// stranger can try: failed attempts are limited per address and for the whole daemon (20 a minute), so a live code
// meets at most 200 guesses in its life against 2^50 possibilities.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const CODE_LENGTH = 10;
export const CODE_TTL_MS = 10 * 60_000;
const CODES_PER_PERSON = 5;
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const NAME_MAX = 60;
const PLATFORMS = new Set(["macos", "ios", "android", "web", "windows", "linux"]);
/** Failed redeems allowed per window: per address, and for the whole daemon. */
export const REDEEM_LIMITS = { windowMs: 60_000, perAddress: 5, overall: 20 };
/** How often a device's last-seen time is written back (it is read on every connect). */
const SEEN_WRITE_MS = 60 * 60_000;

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
    readonly status: 400 | 403 | 429 = 400,
  ) {
    super(message);
  }
}

export const WRONG_CODE = "That code is wrong or has expired";

function hash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** A code as a person might type it: any case, dashes or spaces, I/L for 1 and O for 0. */
export function normalizeCode(value: string): string {
  return value.toUpperCase().replace(/[\s-]/g, "").replace(/[IL]/g, "1").replace(/O/g, "0");
}

function newCode(): string {
  const bytes = randomBytes(CODE_LENGTH);
  let code = "";
  for (const byte of bytes) code += ALPHABET[byte & 31];
  return code;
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

class Window {
  private readonly hits = new Map<string, number[]>();
  constructor(
    private readonly windowMs: number,
    private readonly now: () => number,
  ) {}
  count(key: string): number {
    const since = this.now() - this.windowMs;
    const kept = (this.hits.get(key) ?? []).filter((at) => at > since);
    if (kept.length === 0) this.hits.delete(key);
    else this.hits.set(key, kept);
    return kept.length;
  }
  add(key: string) {
    this.count(key);
    this.hits.set(key, [...(this.hits.get(key) ?? []), this.now()]);
  }
}

export class Devices {
  readonly file: string;
  private records: DeviceRecord[] | undefined;
  private readonly codes = new Map<string, { person: string; expiresAt: number }>();
  private readonly failures: Window;
  private readonly lastWritten = new Map<string, number>();

  constructor(
    root: string,
    private readonly now: () => number = Date.now,
  ) {
    this.file = join(root, "daemon", "devices.json");
    this.failures = new Window(REDEEM_LIMITS.windowMs, now);
  }

  private load(): DeviceRecord[] {
    if (this.records) return this.records;
    if (!existsSync(this.file)) return (this.records = []);
    const parsed = JSON.parse(readFileSync(this.file, "utf8")) as { devices?: unknown };
    this.records = Array.isArray(parsed.devices)
      ? (parsed.devices.filter(
          (row) =>
            typeof row === "object" &&
            row !== null &&
            typeof (row as DeviceRecord).tokenHash === "string" &&
            typeof (row as DeviceRecord).person === "string",
        ) as DeviceRecord[])
      : [];
    return this.records;
  }

  private save(next: DeviceRecord[]) {
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    const temporary = `${this.file}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify({ devices: next }, null, 2) + "\n", { mode: 0o600 });
    renameSync(temporary, this.file);
    this.records = next;
  }

  /** A one-time code that signs a new device in as `person`. */
  pair(person: string): { code: string; expiresAt: number } {
    const now = this.now();
    for (const [code, entry] of this.codes) if (entry.expiresAt <= now) this.codes.delete(code);
    const mine = [...this.codes].filter(([, entry]) => entry.person === person);
    if (mine.length >= CODES_PER_PERSON) this.codes.delete(mine[0]![0]);
    let code = newCode();
    while (this.codes.has(code)) code = newCode();
    const expiresAt = now + CODE_TTL_MS;
    this.codes.set(code, { person, expiresAt });
    return { code, expiresAt };
  }

  /**
   * Trades a code for a device token. `address` is who is asking (the client's IP), for the failure limit. Throws
   * DeviceError: 429 while too many attempts failed, 400 for a wrong or expired code or a bad body.
   */
  redeem(input: unknown, address: string): { token: string; deviceId: string; person: string } {
    if (
      this.failures.count(`ip:${address}`) >= REDEEM_LIMITS.perAddress ||
      this.failures.count("all") >= REDEEM_LIMITS.overall
    )
      throw new DeviceError("Too many tries; wait a minute", 429);
    const body = (typeof input === "object" && input !== null ? input : {}) as Record<
      string,
      unknown
    >;
    const code = typeof body.code === "string" ? normalizeCode(body.code) : "";
    const entry = this.codes.get(code);
    if (!entry || entry.expiresAt <= this.now()) {
      this.failures.add(`ip:${address}`);
      this.failures.add("all");
      if (entry) this.codes.delete(code);
      throw new DeviceError(WRONG_CODE);
    }
    this.codes.delete(code);
    return { ...this.issue(entry.person, body), person: entry.person };
  }

  /**
   * A device token for `person`, who proved who they are another way (a code, or an Access sign-in in the app's web view).
   * `input` may name the device and its platform.
   */
  issue(person: string, input: unknown): { token: string; deviceId: string } {
    const body = (typeof input === "object" && input !== null ? input : {}) as Record<
      string,
      unknown
    >;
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
    const id = (input as { id?: unknown } | null)?.id;
    if (typeof id !== "string") throw new DeviceError("id is required");
    const records = this.load();
    const record = records.find((candidate) => candidate.id === id);
    if (!record || record.person !== person) throw new DeviceError("No such device");
    this.save(records.filter((candidate) => candidate.id !== id));
    return id;
  }
}
