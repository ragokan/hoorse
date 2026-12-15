// How this device names itself to a host in hello, for the host's Devices page. The
// desktop app goes by its machine's name, so two Macs on the same build read as two clients:
// "studio", "desktop", "macOS 26.1". NSH has no machine name API, so core reads it once per run
// through `osascript`. The phones go by their kind and OS version: "iPad",
// "ios", "18.2". NSH reports no Android maker or model, so an Android device names none (the
// host shows its platform) and its version is the release of its API level.
import { platform } from "nsh";
import { run } from "process";
import type { HelloClientInfo } from "@hoorse/protocol/connected-clients";

/** How this device names itself to a host in hello (runtime/platform-label-types.ts). */
export interface PlatformLabel {
  deviceName: string | null;
  platform: string;
  osVersion: string | null;
}

const OS_NAMES: Record<string, string> = { macos: "macOS", windows: "Windows", linux: "Linux" };

/** Android's release for each API level. */
const ANDROID_RELEASES: Record<string, string> = {
  "28": "9",
  "29": "10",
  "30": "11",
  "31": "12",
  "32": "12L",
  "33": "13",
  "34": "14",
  "35": "15",
  "36": "16",
};

/**
 * platform-label.web.ts `platformLabel` for NSH's desktop app, and platform-label.native.ts's on
 * iOS and Android. `deviceName` is the desktop's machine name (null on the phones).
 */
export function platformLabel(
  deviceName: string | null,
  device: Pick<typeof platform, "os" | "version" | "idiom"> = platform,
): PlatformLabel {
  if (device.os === "ios") {
    return { deviceName: device.idiom === "pad" ? "iPad" : "iPhone", platform: "ios", osVersion: device.version || null };
  }
  if (device.os === "android") {
    const level = device.version.split(".")[0] ?? "";
    return { deviceName: deviceName?.trim() || null, platform: "android", osVersion: ANDROID_RELEASES[level] ?? (level || null) };
  }
  const system = OS_NAMES[device.os] ?? device.os;
  return {
    deviceName: deviceName?.trim() || null,
    platform: "desktop",
    osVersion: device.version ? `${system} ${device.version}` : system,
  };
}

/** The hello's `clientInfo`, clamped under the hello schema's bounds (an invalid hello closes the socket). */
export function clientInfoOf(label: PlatformLabel): HelloClientInfo {
  return {
    platform: label.platform.slice(0, 64),
    ...(label.deviceName ? { name: label.deviceName.slice(0, 128) } : {}),
    ...(label.osVersion ? { osVersion: label.osVersion.slice(0, 128) } : {}),
  };
}

type MachineNameReader = () => Promise<string | null>;

/** `computer name of (system info)`: the Mac's name as Sharing shows it. */
const readMachineName: MachineNameReader = async () => {
  if (platform.os !== "macos") return null;
  const out = await run("osascript", ["-e", "computer name of (system info)"], { timeoutMs: 3000 });
  return out.code === 0 ? out.stdout.trim() || null : null;
};

let reader: MachineNameReader = readMachineName;
let cached: Promise<HelloClientInfo> | null = null;

/**
 * This device's hello `clientInfo`, read once per run. A failed read names the device by its
 * platform and OS version only.
 */
export function helloClientInfo(): Promise<HelloClientInfo> {
  cached ??= reader()
    .catch(() => null)
    .then((name) => clientInfoOf(platformLabel(name)));
  return cached;
}

/** Replaces the machine name reader and drops the cached answer (tests). */
export function setMachineNameReader(next: MachineNameReader | null): void {
  reader = next ?? readMachineName;
  cached = null;
}