import { CString, dlopen, ptr, toArrayBuffer } from "bun:ffi";
import { availableParallelism, uptime } from "node:os";
import { basename } from "node:path";
import type { MachineSnapshot } from "@hoorse/protocol/machine";
import type { CpuBaseline, ProcessSample } from "./grouping.js";

type Hardware = Pick<MachineSnapshot, "model" | "cores" | "uptime" | "memory" | "disk" | "swap">;

function cstring(text: string): Buffer {
  return Buffer.from(text + "\0");
}

export function memoryFromVmStatistics(
  vm: Buffer,
  pageSize: number,
  total: number,
): Hardware["memory"] {
  // vm_statistics64 includes speculative pages in free_count. Activity Monitor only
  // subtracts truly free and file-backed pages from physical RAM for Memory Used.
  const free = Math.max(0, vm.readUInt32LE(0) - vm.readUInt32LE(92));
  const fileBacked = vm.readUInt32LE(136);
  const used = Math.max(0, total - (free + fileBacked) * pageSize);
  const wired = vm.readUInt32LE(12) * pageSize;
  const compressed = vm.readUInt32LE(128) * pageSize;
  return { total, used, wired, compressed };
}

export function darwinStatfsAbi(arch: "arm64" | "x64") {
  // The SDK selects the modern inode layout through a different symbol on Intel.
  return {
    symbol: arch === "x64" ? ("statfs$INODE64" as const) : ("statfs" as const),
    blockSize: 0,
    blocks: 8,
    freeBlocks: 16,
  };
}

function load() {
  const diskAbi = darwinStatfsAbi(process.arch === "x64" ? "x64" : "arm64");
  const lib = dlopen("/usr/lib/libSystem.B.dylib", {
    mach_timebase_info: { returns: "i32", args: ["ptr"] },
    mach_host_self: { returns: "u32", args: [] },
    host_statistics: { returns: "i32", args: ["u32", "i32", "ptr", "ptr"] },
    host_statistics64: { returns: "i32", args: ["u32", "i32", "ptr", "ptr"] },
    sysctlbyname: { returns: "i32", args: ["ptr", "ptr", "ptr", "ptr", "u64"] },
    [diskAbi.symbol]: { returns: "i32", args: ["ptr", "ptr"] },
    getpagesize: { returns: "i32", args: [] },
    getloadavg: { returns: "i32", args: ["ptr", "i32"] },
    gethostuuid: { returns: "i32", args: ["ptr", "ptr"] },
  });
  const proc = dlopen("/usr/lib/libproc.dylib", {
    proc_listpids: { returns: "i32", args: ["u32", "u32", "ptr", "i32"] },
    proc_pid_rusage: { returns: "i32", args: ["i32", "i32", "ptr"] },
    proc_pidpath: { returns: "i32", args: ["i32", "ptr", "u32"] },
    proc_name: { returns: "i32", args: ["i32", "ptr", "u32"] },
  });
  const cf = dlopen("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation", {
    CFStringCreateWithCString: { returns: "ptr", args: ["ptr", "ptr", "u32"] },
    CFStringGetCString: { returns: "bool", args: ["ptr", "ptr", "i64", "u32"] },
    CFURLCreateFromFileSystemRepresentation: {
      returns: "ptr",
      args: ["ptr", "ptr", "i64", "bool"],
    },
    CFURLGetFileSystemRepresentation: { returns: "bool", args: ["ptr", "bool", "ptr", "i64"] },
    CFArrayGetCount: { returns: "i64", args: ["ptr"] },
    CFArrayGetValueAtIndex: { returns: "ptr", args: ["ptr", "i64"] },
    CFBundleCreate: { returns: "ptr", args: ["ptr", "ptr"] },
    CFBundleGetValueForInfoDictionaryKey: { returns: "ptr", args: ["ptr", "ptr"] },
    CFGetTypeID: { returns: "u64", args: ["ptr"] },
    CFDataGetTypeID: { returns: "u64", args: [] },
    CFDataGetLength: { returns: "i64", args: ["ptr"] },
    CFDataGetBytePtr: { returns: "ptr", args: ["ptr"] },
    CFStringGetTypeID: { returns: "u64", args: [] },
    CFRelease: { returns: "void", args: ["ptr"] },
  });
  const io = dlopen("/System/Library/Frameworks/IOKit.framework/IOKit", {
    IORegistryEntryFromPath: { returns: "u32", args: ["u32", "ptr"] },
    IORegistryEntryCreateCFProperty: { returns: "ptr", args: ["u32", "ptr", "ptr", "u32"] },
    IOObjectRelease: { returns: "i32", args: ["u32"] },
  });
  const ls = dlopen("/System/Library/Frameworks/CoreServices.framework/CoreServices", {
    LSCopyApplicationURLsForBundleIdentifier: { returns: "ptr", args: ["ptr", "ptr"] },
  });
  let host: number | undefined;
  let model: string | undefined;
  const utf8 = 0x08000100;
  const sysctlBuffer = Buffer.alloc(256);
  const size = Buffer.alloc(8);
  const kernelModel = cstring("hw.model");
  const ramSize = cstring("hw.memsize");
  const swapUsage = cstring("vm.swapusage");
  const dataVolume = cstring("/System/Volumes/Data");
  const volume = Buffer.alloc(4096);
  const vm = Buffer.alloc(512);
  const count = new Uint32Array(1);
  const cpu = new Uint32Array(4);
  const averages = new Float64Array(3);
  const pathBuffer = Buffer.alloc(4096);
  const usage = new BigUint64Array(12); // rusage_info_v0, including two slots for UUID.
  let pids = new Int32Array(1024);
  const pageSize = lib.symbols.getpagesize();
  const timebaseInfo = new Uint32Array(2);
  if (lib.symbols.mach_timebase_info(timebaseInfo) !== 0 || !timebaseInfo[0] || !timebaseInfo[1])
    throw new Error("Cannot read machine CPU timebase");
  const timebase = { numer: timebaseInfo[0], denom: timebaseInfo[1] };

  function sysctl(name: Uint8Array): Buffer {
    size.writeBigUInt64LE(BigInt(sysctlBuffer.length));
    if (lib.symbols.sysctlbyname(name, sysctlBuffer, size, null, 0) !== 0)
      throw new Error("Cannot read machine sysctl");
    return sysctlBuffer;
  }

  function marketingModel(): string | null {
    const product = io.symbols.IORegistryEntryFromPath(0, cstring("IODeviceTree:/product"));
    if (!product) return null;
    const key = cf.symbols.CFStringCreateWithCString(null, cstring("product-name"), utf8);
    const value = key ? io.symbols.IORegistryEntryCreateCFProperty(product, key, null, 0) : null;
    if (key) cf.symbols.CFRelease(key);
    io.symbols.IOObjectRelease(product);
    if (!value) return null;
    try {
      if (cf.symbols.CFGetTypeID(value) !== cf.symbols.CFDataGetTypeID()) return null;
      const length = Number(cf.symbols.CFDataGetLength(value));
      const bytes = cf.symbols.CFDataGetBytePtr(value);
      if (!bytes || length <= 0 || length > 256) return null;
      const text = Buffer.from(toArrayBuffer(bytes, 0, length)).toString("utf8");
      return text.split("\0", 1)[0].trim() || null;
    } finally {
      cf.symbols.CFRelease(value);
    }
  }

  function sampleHardware(): Hardware {
    host ??= lib.symbols.mach_host_self();
    model ??= marketingModel() ?? new CString(ptr(sysctl(kernelModel))).toString();
    const total = Number(sysctl(ramSize).readBigUInt64LE(0));
    const swapBuffer = sysctl(swapUsage);
    const swap = {
      used: Number(swapBuffer.readBigUInt64LE(16)),
      total: Number(swapBuffer.readBigUInt64LE(0)),
    };
    count[0] = vm.length / 4;
    if (lib.symbols.host_statistics64(host, 4, vm, count) !== 0)
      throw new Error("Cannot read machine memory statistics");
    const memory = memoryFromVmStatistics(vm, pageSize, total);
    if (lib.symbols[diskAbi.symbol](dataVolume, volume) !== 0)
      throw new Error("Cannot read the data volume");
    const blockSize = volume.readUInt32LE(diskAbi.blockSize);
    const capacity = Number(volume.readBigUInt64LE(diskAbi.blocks)) * blockSize;
    const free = Number(volume.readBigUInt64LE(diskAbi.freeBlocks)) * blockSize;
    const disk = { total: capacity, free, used: Math.max(0, capacity - free) };
    return {
      model,
      cores: availableParallelism(),
      uptime: Math.floor(uptime()),
      disk,
      memory,
      swap,
    };
  }

  function sampleCpu(previous?: CpuBaseline): CpuBaseline {
    host ??= lib.symbols.mach_host_self();
    const at = performance.now();
    count[0] = cpu.length;
    if (lib.symbols.host_statistics(host, 3, cpu, count) !== 0)
      throw new Error("Cannot read machine CPU statistics");
    const [user, system, idle, nice] = cpu;
    const ticks = { user, system, idle, nice };
    let bytes = proc.symbols.proc_listpids(1, 0, pids, pids.byteLength);
    while (bytes === pids.byteLength && pids.length < 65536) {
      pids = new Int32Array(pids.length * 2);
      bytes = proc.symbols.proc_listpids(1, 0, pids, pids.byteLength);
    }
    if (bytes <= 0) throw new Error("Cannot enumerate machine processes");
    const processes = new Map<number, ProcessSample>();
    for (let i = 0; i < bytes / 4; i++) {
      const pid = pids[i];
      if (!pid || proc.symbols.proc_pid_rusage(pid, 0, usage) !== 0) continue;
      const started = usage[10];
      const time = usage[2] + usage[3];
      const memory = Number(usage[9]);
      const earlier = previous?.processes.get(pid);
      // Do not reuse executable identity across ticks: exec() can change paths without a new PID.
      const length = proc.symbols.proc_pidpath(pid, pathBuffer, pathBuffer.length);
      const path = length > 0 ? new CString(ptr(pathBuffer)).toString() : "";
      let name = basename(path);
      if (!name) {
        const nameLength = proc.symbols.proc_name(pid, pathBuffer, pathBuffer.length);
        if (nameLength > 0) name = new CString(ptr(pathBuffer)).toString();
        else if (earlier?.started === started) name = earlier.name;
      }
      if (name) processes.set(pid, { pid, started, time, memory, name, path });
    }
    return { at, ticks, processes };
  }

  /** IOPlatformUUID in hex, the identity `ioreg` reports for this Mac over SSH. */
  function hardwareUuid(): string | null {
    const uuid = Buffer.alloc(16);
    const wait = new BigInt64Array([1n, 0n]); // struct timespec { 1 s, 0 ns }
    return lib.symbols.gethostuuid(uuid, wait) === 0 ? uuid.toString("hex") : null;
  }

  function loadAverage(): MachineSnapshot["cpu"]["load"] {
    if (lib.symbols.getloadavg(averages, 3) !== 3)
      throw new Error("Cannot read machine load averages");
    return [averages[0], averages[1], averages[2]];
  }

  function bundleIdString(value: string) {
    return cf.symbols.CFStringCreateWithCString(null, cstring(value), utf8);
  }

  function extensionOwner(extensionId: string): string | null {
    let id = extensionId;
    while (id.includes(".")) {
      const identifier = bundleIdString(id);
      if (!identifier) return null;
      const urls = ls.symbols.LSCopyApplicationURLsForBundleIdentifier(identifier, null);
      cf.symbols.CFRelease(identifier);
      if (urls) {
        try {
          const path = firstBundlePath(urls);
          if (path) return path;
        } finally {
          cf.symbols.CFRelease(urls);
        }
      }
      id = id.slice(0, id.lastIndexOf("."));
    }
    return null;
  }

  function firstBundlePath(
    urls: ReturnType<typeof ls.symbols.LSCopyApplicationURLsForBundleIdentifier>,
  ): string | null {
    if (cf.symbols.CFArrayGetCount(urls) <= 0) return null;
    const url = cf.symbols.CFArrayGetValueAtIndex(urls, 0);
    if (
      !url ||
      !cf.symbols.CFURLGetFileSystemRepresentation(url, true, pathBuffer, pathBuffer.length)
    )
      return null;
    const path = new CString(ptr(pathBuffer)).toString();
    return path.endsWith("/") ? path.slice(0, -1) : path;
  }

  function bundleIconNames(path: string): string[] {
    const encoded = Buffer.from(path);
    const url = cf.symbols.CFURLCreateFromFileSystemRepresentation(
      null,
      encoded,
      encoded.length,
      true,
    );
    if (!url) return [];
    const bundle = cf.symbols.CFBundleCreate(null, url);
    cf.symbols.CFRelease(url);
    if (!bundle) return [];
    function read(key: string): string | null {
      const property = bundleIdString(key);
      if (!property) return null;
      const value = cf.symbols.CFBundleGetValueForInfoDictionaryKey(bundle, property);
      cf.symbols.CFRelease(property);
      if (!value || cf.symbols.CFGetTypeID(value) !== cf.symbols.CFStringGetTypeID()) return null;
      if (!cf.symbols.CFStringGetCString(value, pathBuffer, pathBuffer.length, utf8)) return null;
      return new CString(ptr(pathBuffer)).toString();
    }
    try {
      return [read("CFBundleIconFile"), read("CFBundleIconName")].filter((name) => name !== null);
    } finally {
      cf.symbols.CFRelease(bundle);
    }
  }
  return {
    timebase,
    sampleHardware,
    sampleCpu,
    loadAverage,
    hardwareUuid,
    extensionOwner,
    bundleIconNames,
  };
}

let native: ReturnType<typeof load> | undefined;
export function darwinMachine() {
  if (process.platform !== "darwin") return null;
  return (native ??= load());
}
