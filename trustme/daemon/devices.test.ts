import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CODE_TTL_MS,
  DeviceError,
  Devices,
  normalizeCode,
  REDEEM_LIMITS,
  WRONG_CODE,
} from "./devices";

async function withDevices(
  run: (devices: Devices, root: string, clock: { now: number }) => Promise<void>,
) {
  const root = await mkdtemp(join(tmpdir(), "trustme-devices-"));
  const clock = { now: 1_000_000 };
  try {
    await run(new Devices(root, () => clock.now), root, clock);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("a code signs one device in as the person who made it, once, and only its hash is kept", async () => {
  await withDevices(async (devices, root) => {
    const { code, expiresAt } = devices.pair("sam");
    expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{10}$/);
    expect(expiresAt).toBe(1_000_000 + CODE_TTL_MS);
    const typed = `${code.slice(0, 5).toLowerCase()}-${code.slice(5)}`;
    const signed = devices.redeem(
      { code: typed, name: "  Sam's phone  ", platform: "android" },
      "10.0.0.2",
    );
    expect(signed.person).toBe("sam");
    expect(signed.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(() => devices.redeem({ code, name: "again" }, "10.0.0.2")).toThrow(WRONG_CODE);
    const file = join(root, "daemon", "devices.json");
    const saved = await readFile(file, "utf8");
    expect(saved).not.toContain(signed.token);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(devices.authenticate(signed.token)?.person).toBe("sam");
    expect(devices.authenticate(signed.token + "x")).toBeUndefined();
    expect(devices.authenticate("short")).toBeUndefined();
    expect(devices.list("sam", signed.deviceId)).toEqual([
      {
        id: signed.deviceId,
        name: "Sam's phone",
        platform: "android",
        createdAt: 1_000_000,
        lastSeenAt: 1_000_000,
        current: true,
      },
    ]);
    expect(devices.list("sam")[0]?.current).toBe(false);
    expect(devices.list("robin")).toEqual([]);
    // A restarted daemon reads the same devices.
    expect(new Devices(root).authenticate(signed.token)?.id).toBe(signed.deviceId);
  });
});

test("codes expire, and a person keeps at most five live ones", async () => {
  await withDevices(async (devices, _root, clock) => {
    const old = devices.pair("sam").code;
    clock.now += CODE_TTL_MS;
    expect(() => devices.redeem({ code: old }, "10.0.0.2")).toThrow(WRONG_CODE);
    const codes = Array.from({ length: 6 }, () => devices.pair("sam").code);
    expect(() => devices.redeem({ code: codes[0] }, "10.0.0.3")).toThrow(WRONG_CODE);
    expect(devices.redeem({ code: codes[5] }, "10.0.0.3").person).toBe("sam");
  });
});

test("failed redeems are limited per address and for the whole daemon", async () => {
  await withDevices(async (devices, _root, clock) => {
    const live = devices.pair("alex").code;
    for (let i = 0; i < REDEEM_LIMITS.perAddress; i++)
      expect(() => devices.redeem({ code: "0000000000" }, "10.0.0.9")).toThrow(WRONG_CODE);
    let refused: unknown;
    try {
      devices.redeem({ code: live }, "10.0.0.9");
    } catch (error) {
      refused = error;
    }
    expect(refused).toBeInstanceOf(DeviceError);
    expect((refused as DeviceError).status).toBe(429);
    // Other addresses keep trying until the daemon-wide limit.
    for (let i = REDEEM_LIMITS.perAddress; i < REDEEM_LIMITS.overall; i++)
      expect(() => devices.redeem({ code: "0000000000" }, `10.1.0.${i}`)).toThrow(WRONG_CODE);
    expect(() => devices.redeem({ code: live }, "10.2.0.1")).toThrow(/Too many/);
    clock.now += REDEEM_LIMITS.windowMs + 1;
    expect(devices.redeem({ code: live }, "10.0.0.9").person).toBe("alex");
  });
});

test("a person signs out their own devices only", async () => {
  await withDevices(async (devices) => {
    const sam = devices.redeem({ code: devices.pair("sam").code, platform: "macos" }, "10.0.0.2");
    expect(() => devices.revoke("robin", { id: sam.deviceId })).toThrow(/No such device/);
    expect(devices.revoke("sam", { id: sam.deviceId })).toBe(sam.deviceId);
    expect(devices.authenticate(sam.token)).toBeUndefined();
    expect(devices.list("sam")).toEqual([]);
  });
});

test("a typed code forgives case, dashes and look-alike letters", () => {
  expect(normalizeCode("ab-cd ef ghio")).toBe("ABCDEFGH10");
});
