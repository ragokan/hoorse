import { DiskLru } from "../utils/disk-lru.js";
import { mkdir, mkdtemp, realpath, rename, rm, stat } from "node:fs/promises";
import { basename, join, sep } from "node:path";
import type { MachineIconResult } from "@hoorse/protocol/machine";

const MAX_PNG_BYTES = 48 * 1024;
const MAX_ICNS_BYTES = 8 * 1024 * 1024;
const MAX_CATALOG_BYTES = 128 * 1024 * 1024;
const CONVERSION_MS = 2000;
export const MACHINE_ICON_RETRY = { png: null, retryable: true } as const;

export interface IconSource {
  bundle: string;
  path: string;
  revision: string;
  kind: "icns" | "catalog";
  iconName?: string;
}

async function resource(
  bundle: string,
  path: string,
  kind: IconSource["kind"],
): Promise<IconSource | null> {
  const canonical = await realpath(path).catch(() => null);
  if (!canonical?.startsWith(bundle + sep)) return null;
  const info = await stat(canonical, { bigint: true }).catch(() => null);
  if (!info?.isFile() || info.size > (kind === "icns" ? MAX_ICNS_BYTES : MAX_CATALOG_BYTES))
    return null;
  const revision = [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(":");
  return { bundle, path: canonical, revision, kind };
}

export async function findIconSource(
  bundle: string,
  names: (bundle: string) => string[],
): Promise<IconSource | null> {
  const canonical = await realpath(bundle).catch(() => null);
  if (!canonical) return null;
  const resources = await realpath(join(canonical, "Contents", "Resources")).catch(() => null);
  if (!resources?.startsWith(canonical + sep)) return null;
  const declared = names(canonical);
  for (const name of declared) {
    if (!name || basename(name) !== name) continue;
    const filename = name.endsWith(".icns") ? name : name + ".icns";
    const source = await resource(canonical, join(resources, filename), "icns");
    if (source?.path.startsWith(resources + sep)) return source;
  }
  if (!declared.length) return null;
  const catalog = await resource(canonical, join(resources, "Assets.car"), "catalog");
  return catalog?.path.startsWith(resources + sep)
    ? { ...catalog, iconName: declared.join("\0") }
    : null;
}

export function iconKey(source: IconSource): string {
  return new Bun.CryptoHasher("sha256")
    .update(
      JSON.stringify([source.kind, source.bundle, source.path, source.revision, source.iconName]),
    )
    .digest("hex");
}

// Use a child process so an AppKit/Launch Services stall is subject to the same budget as sips.
// Bundle and output are argv, never interpolated into this script.
const renderAppIcon = `ObjC.import("AppKit");
function run(argv) {
  const image = $.NSWorkspace.sharedWorkspace.iconForFile(argv[0]);
  const fixed = $.NSImage.alloc.initWithSize($.NSMakeSize(64, 64));
  fixed.lockFocus;
  image.drawInRectFromRectOperationFraction(
    $.NSMakeRect(0, 0, 64, 64), $.NSMakeRect(0, 0, 0, 0), $.NSCompositingOperationCopy, 1);
  fixed.unlockFocus;
  const png = $.NSBitmapImageRep.imageRepWithData(fixed.TIFFRepresentation)
    .representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $.NSDictionary.dictionary);
  if (!png.writeToFileAtomically(argv[1], true)) throw Error("Cannot save application icon");
}
`;

async function convertIcon(source: IconSource, scratch: string, output: string): Promise<boolean> {
  const deadline = performance.now() + CONVERSION_MS;
  async function run(cmd: string[]) {
    const timeout = Math.floor(deadline - performance.now());
    if (timeout <= 0) return false;
    return (await Bun.spawn({ cmd, stdout: "ignore", stderr: "ignore", timeout }).exited) === 0;
  }
  let input = source.path;
  if (source.kind === "catalog") {
    input = join(scratch, "workspace.png");
    if (
      !(await run([
        "/usr/bin/osascript",
        "-l",
        "JavaScript",
        "-e",
        renderAppIcon,
        "--",
        source.bundle,
        input,
      ]))
    )
      return false;
    const bytes = (await stat(input)).size;
    if (!bytes || bytes > 512 * 1024) return false;
  }
  return run(["/usr/bin/sips", "-s", "format", "png", "-Z", "64", input, "--out", output]);
}

interface IconLimits {
  entries: number;
  bytes: number;
}

export class MachineIconCache {
  private index: DiskLru | undefined;
  // One job per daemon, including cache population. Equivalent requests across sockets share it.
  private job: { key: string; result: Promise<MachineIconResult> } | undefined;
  private readonly dir: string;

  constructor(
    home: string,
    private readonly limits: IconLimits = { entries: 128, bytes: 4 * 1024 * 1024 },
    private readonly convert = convertIcon,
  ) {
    this.dir = join(home, "machine-icons");
  }

  get(key: string, source: IconSource): Promise<MachineIconResult> {
    const pending = this.job;
    if (pending) return pending.key === key ? pending.result : Promise.resolve(MACHINE_ICON_RETRY);
    const result = this.readOrConvert(key, source)
      .catch(() => MACHINE_ICON_RETRY)
      .finally(() => {
        this.job = undefined;
      });
    this.job = { key, result };
    return result;
  }

  private async init() {
    if (this.index) return this.index;
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const index = new DiskLru(this.dir, this.limits);
    await index.scan(
      /^[a-f0-9]{64}\.png$/,
      async (entry, path) => {
        if (entry.isDirectory() && /^icon-[a-z0-9]{6}$/i.test(entry.name))
          await rm(path, { recursive: true, force: true });
      },
      MAX_PNG_BYTES,
    );
    return (this.index = index);
  }

  private async readOrConvert(key: string, source: IconSource): Promise<MachineIconResult> {
    const index = await this.init();
    const name = key + ".png";
    const path = join(this.dir, name);
    const saved = index.get(name);
    if (saved !== undefined) {
      // Touch only the in-memory order, leaving an unchanged cached file untouched.
      index.delete(name);
      const png = await Bun.file(path)
        .bytes()
        .catch(() => null);
      if (png?.length === saved.size) {
        index.set(name, saved);
        return { png: Buffer.from(png).toString("base64") };
      }
      await rm(path, { force: true });
    }
    const before = await resource(source.bundle, source.path, source.kind);
    if (before?.revision !== source.revision) return MACHINE_ICON_RETRY;
    const scratch = await mkdtemp(join(this.dir, "icon-"));
    const temp = join(scratch, "icon.png");
    try {
      if (!(await this.convert(source, scratch, temp))) return MACHINE_ICON_RETRY;
      const size = (await stat(temp)).size;
      if (!size || size > MAX_PNG_BYTES || size > this.limits.bytes || this.limits.entries < 1)
        return MACHINE_ICON_RETRY;
      const after = await resource(source.bundle, source.path, source.kind);
      if (after?.revision !== source.revision) return MACHINE_ICON_RETRY;
      const png = Buffer.from(await Bun.file(temp).bytes()).toString("base64");
      await index.prune("", size, 1);
      await rename(temp, path);
      index.set(name, { size });
      return { png };
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  }
}
