import { constants } from "node:fs";
import { open, opendir, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { boundedProbe } from "../shared/bounded-probe";
import { withinRoot } from "../shared/path";
import { ttlMemo } from "../shared/ttl-memo";

const maxIconBytes = 32 * 1024;
const priorityDirectories = ["public", "static", "priv/static", "assets", "images", "img"];
const ignored = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  ".next",
  ".nuxt",
  ".output",
  "coverage",
  ".cache",
  "vendor",
  "src",
  "lib",
  "test",
  "tests",
  "__tests__",
]);
// Keep the existing 0.7 icon ranking, including PNG frames inside ICO containers.
const patterns = [
  /^favicon\.svg$/i,
  /^favicon\.png$/i,
  /^favicon-.*\.svg$/i,
  /^favicon-.*\.png$/i,
  /^favico\.svg$/i,
  /^favico\.png$/i,
  /^icon\.svg$/i,
  /^icon\.png$/i,
  /^app-icon\.svg$/i,
  /^app-icon\.png$/i,
  /^apple-touch-icon\.png$/i,
  /^apple-touch-icon-.*\.png$/i,
  /^icon-.*\.png$/i,
  /^android-chrome-.*\.png$/i,
  /^safari-pinned-tab\.svg$/i,
  /^mstile-.*\.png$/i,
  /^logo\.svg$/i,
  /^logo\.png$/i,
  /^favicon\.ico$/i,
  /^favico\.ico$/i,
];
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function icoFrame(buffer: Buffer) {
  if (buffer.length < 6 || buffer.readUInt16LE(0) !== 0 || buffer.readUInt16LE(2) !== 1)
    return undefined;
  let best: Buffer | undefined;
  let width = -1;
  for (let index = 0; index < buffer.readUInt16LE(4); index++) {
    const entry = 6 + index * 16;
    if (entry + 16 > buffer.length) break;
    const size = buffer.readUInt32LE(entry + 8);
    const offset = buffer.readUInt32LE(entry + 12);
    if (offset + size > buffer.length) continue;
    const frame = buffer.subarray(offset, offset + size);
    const nextWidth = buffer[entry] || 256;
    if (frame.subarray(0, 8).equals(pngSignature) && nextWidth > width) {
      best = frame;
      width = nextWidth;
    }
  }
  return best;
}

function imageUri(bytes: Buffer, filename: string): string | undefined {
  const frame = icoFrame(bytes);
  const buffer = frame ?? bytes;
  if (buffer.subarray(0, 8).equals(pngSignature)) {
    if (
      buffer.length < 24 ||
      !buffer.readUInt32BE(16) ||
      buffer.readUInt32BE(16) !== buffer.readUInt32BE(20)
    )
      return undefined;
    return `data:image/png;base64,${buffer.toString("base64")}`;
  }
  if (filename.toLowerCase().endsWith(".svg") && /<svg\b/i.test(buffer.toString("utf8")))
    return `data:image/svg+xml;base64,${buffer.toString("base64")}`;
  if (
    buffer.length >= 6 &&
    buffer.readUInt16LE(0) === 0 &&
    buffer.readUInt16LE(2) === 1 &&
    buffer.readUInt16LE(4)
  )
    return `data:image/x-icon;base64,${buffer.toString("base64")}`;
  return undefined;
}

async function readIcon(root: string, filename: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const canonical = await realpath(filename);
  if (!withinRoot(root, canonical)) return undefined;
  const file = await open(
    canonical,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const before = await file.stat();
    if (!before.isFile() || before.size > maxIconBytes) return undefined;
    const buffer = Buffer.alloc(maxIconBytes + 1);
    let length = 0;
    while (length < buffer.length) {
      signal?.throwIfAborted();
      const read = await file.read(buffer, length, buffer.length - length, length);
      if (!read.bytesRead) break;
      length += read.bytesRead;
    }
    if (length > maxIconBytes) return undefined;
    const after = await realpath(filename);
    if (after !== canonical || !withinRoot(root, after)) return undefined;
    const current = await stat(after);
    if (current.dev !== before.dev || current.ino !== before.ino) return undefined;
    return imageUri(buffer.subarray(0, length), filename);
  } finally {
    await file.close();
  }
}

export async function discoverProjectIcon(directory: string, signal?: AbortSignal) {
  const root = await realpath(directory);
  // A native global project can use the filesystem root, which is not a repository asset root.
  if (root === path.parse(root).root) return undefined;
  let remainingDirectories = 96;
  async function entries(folder: string) {
    signal?.throwIfAborted();
    if (remainingDirectories-- <= 0) return [];
    try {
      const canonical = await realpath(folder);
      if (!withinRoot(root, canonical)) return [];
      const result = [];
      for await (const entry of await opendir(canonical)) {
        signal?.throwIfAborted();
        result.push(entry);
        if (result.length === 96) break;
      }
      return result;
    } catch {
      signal?.throwIfAborted();
      return [];
    }
  }
  async function scan(folder: string, depth: number): Promise<string | undefined> {
    const children = await entries(folder);
    for (const pattern of patterns)
      for (const child of children) {
        if (!pattern.test(child.name)) continue;
        const icon = await readIcon(root, path.join(folder, child.name), signal).catch(() => {
          signal?.throwIfAborted();
          return undefined;
        });
        if (icon) return icon;
      }
    if (depth)
      for (const child of children) {
        if ((!child.isDirectory() && !child.isSymbolicLink()) || ignored.has(child.name)) continue;
        const icon = await scan(path.join(folder, child.name), depth - 1);
        if (icon) return icon;
      }
    return undefined;
  }
  for (const name of priorityDirectories) {
    const icon = await scan(path.join(root, name), 2);
    if (icon) return icon;
  }
  let packages = 0;
  for (const name of ["packages", "apps"])
    for (const child of await entries(path.join(root, name))) {
      if (!child.isDirectory() || ignored.has(child.name)) continue;
      if (++packages > 16) break;
      const folder = path.join(root, name, child.name);
      for (const priority of priorityDirectories) {
        const icon = await scan(path.join(folder, priority), 2);
        if (icon) return icon;
      }
      const icon = await scan(folder, 0);
      if (icon) return icon;
    }
  return scan(root, 0);
}

export function createIconProbe({
  discover = discoverProjectIcon,
  concurrency = 4,
  timeoutMs = 2_000,
  ttlMs = 10 * 60_000,
}: {
  discover?: (directory: string, signal?: AbortSignal) => Promise<string | undefined>;
  concurrency?: number;
  timeoutMs?: number;
  ttlMs?: number;
} = {}) {
  const probe = boundedProbe<string | undefined>({ concurrency, timeoutMs, fallback: undefined });
  // A finished scan is kept, including "no icon": every list would otherwise walk each icon-less
  // folder again. A scan that timed out or failed is not, and a busy probe answers without one.
  const remember = ttlMemo(ttlMs, 256);
  return async (directory: string, signal?: AbortSignal): Promise<string | undefined> => {
    signal?.throwIfAborted();
    const result = await probe(async () => {
      try {
        return await remember(directory, () => discover(directory, signal));
      } catch {
        signal?.throwIfAborted();
        return undefined;
      }
    });
    signal?.throwIfAborted();
    return result;
  };
}

const iconProbeKey = Symbol.for("opencode-improved.projects.icon-probe.v1");
const globals = globalThis as typeof globalThis & {
  [iconProbeKey]?: ReturnType<typeof createIconProbe>;
};

interface IconProject {
  canonical: string;
  icon?: { url?: string; override?: string };
}

export async function withProjectIcons<T extends IconProject>(
  projects: readonly T[],
  signal?: AbortSignal,
): Promise<T[]> {
  const result = [...projects];
  // Leave room for the native RPC envelope and unchanged project metadata under the tunnel cap.
  let budget = Math.min(
    1024 * 1024,
    8 * 1024 * 1024 - Buffer.byteLength(JSON.stringify({ output: projects })) - 1024,
  );
  let next = 0;
  let searched = 0;
  async function worker() {
    while (next < projects.length && budget > 0) {
      signal?.throwIfAborted();
      const index = next++;
      const project = projects[index];
      if (project.icon?.url || project.icon?.override) continue;
      if (++searched > 64) return;
      const url = await (globals[iconProbeKey] ??= createIconProbe())(
        project.canonical,
        signal,
      ).catch(() => {
        signal?.throwIfAborted();
        return undefined;
      });
      if (!url) continue;
      const updated = { ...project, icon: { ...project.icon, url } };
      const bytes =
        Buffer.byteLength(JSON.stringify(updated)) - Buffer.byteLength(JSON.stringify(project));
      if (bytes > budget) continue;
      budget -= bytes;
      result[index] = updated;
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, projects.length) }, worker));
  return result;
}
