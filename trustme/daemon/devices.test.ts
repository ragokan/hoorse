import { expect, test } from "bun:test";
import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Devices } from "./devices";
import { removeAfter } from "../../test-utils/remove-after";

async function withDevices(run: (devices: Devices, root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "trustme-devices-"));
  using _removal = removeAfter(root);
  await run(new Devices(root, () => 1_000_000), root);
}

test("a device token signs one device in as its person, and only its hash is kept", async () => {
  await withDevices(async (devices, root) => {
    const signed = devices.issue("sam", { name: "  Sam's phone  ", platform: "android" });
    expect(signed.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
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

test("a person signs out their own devices only", async () => {
  await withDevices(async (devices) => {
    const sam = devices.issue("sam", { platform: "macos" });
    expect(() => devices.revoke("robin", { id: sam.deviceId })).toThrow(/No such device/);
    expect(devices.revoke("sam", { id: sam.deviceId })).toBe(sam.deviceId);
    expect(devices.authenticate(sam.token)).toBeUndefined();
    expect(devices.list("sam")).toEqual([]);
  });
});
