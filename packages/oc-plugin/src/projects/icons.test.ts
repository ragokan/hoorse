import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createIconProbe, discoverProjectIcon, withProjectIcons } from "./icons";

const svg =
  '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="blue"/></svg>';
const uri = `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
async function fixture(run: (root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "project-icons-"));
  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
async function put(root: string, relative: string, content = svg) {
  const filename = join(root, relative);
  await mkdir(dirname(filename), { recursive: true });
  await Bun.write(filename, content);
}

test.each([
  "priv/static/nested/icons/favicon-16.svg",
  "packages/web/static/favicon.svg",
  "apps/site/public/brand/icon.svg",
  "favicon.svg",
])("discovers the legacy location %s", async (relative) => {
  await fixture(async (root) => {
    await put(root, relative);
    expect(await discoverProjectIcon(root)).toBe(uri);
  });
});

test("keeps priority directories and filename ranking", async () => {
  await fixture(async (root) => {
    await put(root, "static/logo.svg", svg.replace("blue", "green"));
    await put(root, "static/favicon.svg");
    await put(root, "assets/favicon.svg", svg.replace("blue", "red"));
    expect(await discoverProjectIcon(root)).toBe(uri);
  });
});

test("projects preserve native URLs, effective overrides, color and unrelated metadata", async () => {
  await fixture(async (canonical) => {
    await put(canonical, "static/favicon.svg");
    const rows = [
      { canonical, icon: { url: "native", color: "blue" }, name: "Native" },
      { canonical, icon: { override: "custom" }, name: "Custom" },
      {
        canonical,
        icon: { override: "", color: "red" },
        name: "Automatic",
        extra: { retained: true },
      },
    ];
    const before = JSON.stringify(rows);
    const enriched = await withProjectIcons(rows);
    expect(enriched[0]).toBe(rows[0]);
    expect(enriched[1]).toBe(rows[1]);
    expect(JSON.stringify(enriched[2])).toBe(
      JSON.stringify({ ...rows[2], icon: { ...rows[2].icon, url: uri } }),
    );
    expect(JSON.stringify(rows)).toBe(before);
    expect(await withProjectIcons([{ ...rows[2], icon: { url: "later-native" } }])).toEqual([
      { ...rows[2], icon: { url: "later-native" } },
    ]);
  });
});

test("refuses file and directory escapes, permits contained links", async () => {
  await fixture(async (root) => {
    await fixture(async (outside) => {
      await put(outside, "favicon.svg");
      await mkdir(join(root, "static"));
      await symlink(join(outside, "favicon.svg"), join(root, "static/favicon.svg"));
      await symlink(outside, join(root, "static/linked"));
      expect(await discoverProjectIcon(root)).toBeUndefined();
      await rm(join(root, "static/favicon.svg"));
      await put(root, "brand.svg");
      await symlink(join(root, "brand.svg"), join(root, "static/favicon.svg"));
      expect(await discoverProjectIcon(root)).toBe(uri);
    });
  });
});

test("skips oversized images and paths below the legacy depth", async () => {
  await fixture(async (root) => {
    await put(root, "static/favicon.svg", svg + " ".repeat(32 * 1024));
    await put(root, "assets/a/b/c/favicon.svg");
    expect(await discoverProjectIcon(root)).toBeUndefined();
  });
});

test("extracts a PNG frame from an ICO without changing the source", async () => {
  await fixture(async (root) => {
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==",
      "base64",
    );
    const ico = Buffer.alloc(22 + png.length);
    ico.writeUInt16LE(1, 2);
    ico.writeUInt16LE(1, 4);
    ico[6] = 1;
    ico[7] = 1;
    ico.writeUInt32LE(png.length, 14);
    ico.writeUInt32LE(22, 18);
    png.copy(ico, 22);
    await mkdir(join(root, "static"));
    await Bun.write(join(root, "static/favicon.ico"), ico);
    expect(await discoverProjectIcon(root)).toBe(`data:image/png;base64,${png.toString("base64")}`);
  });
});

test("bounds added data and preserves all rows when the metadata budget is exhausted", async () => {
  await fixture(async (canonical) => {
    await put(canonical, "static/favicon.svg", svg + " ".repeat(30 * 1024));
    const rows = Array.from({ length: 40 }, (_, id) => ({ id, canonical }));
    const result = await withProjectIcons(rows);
    expect(result).toHaveLength(rows.length);
    expect(result.filter((row) => "icon" in row).length).toBeGreaterThan(0);
    expect(result.filter((row) => "icon" in row).length).toBeLessThan(rows.length);
    expect(
      Buffer.byteLength(JSON.stringify(result)) - Buffer.byteLength(JSON.stringify(rows)),
    ).toBeLessThanOrEqual(1024 * 1024);
    const large = [{ canonical, name: "x".repeat(8 * 1024 * 1024 - 2048) }];
    expect(await withProjectIcons(large)).toEqual(large);
  });
});

test("cancellation is not converted to an absent icon", async () => {
  await fixture(async (canonical) => {
    const abort = new AbortController();
    const reason = new Error("Stopped icon read");
    abort.abort(reason);
    await expect(withProjectIcons([{ canonical }], abort.signal)).rejects.toBe(reason);
  });
});

test("a stuck icon filesystem read is bounded across concurrent project lists", async () => {
  const pending = Promise.withResolvers<string | undefined>();
  let calls = 0;
  const probe = createIconProbe({
    discover: async () => {
      calls++;
      return pending.promise;
    },
    concurrency: 2,
    timeoutMs: 10,
  });
  try {
    expect(await Promise.all(Array.from({ length: 8 }, (_, id) => probe(`/stuck/${id}`)))).toEqual(
      Array.from({ length: 8 }, () => undefined),
    );
    expect(calls).toBe(2);
    expect(await probe("/still-stuck")).toBeUndefined();
    expect(calls).toBe(2);
  } finally {
    pending.resolve(undefined);
  }
});

test("a finished scan is kept, an icon-less folder included, and a failed or stuck one is not", async () => {
  const scans: string[] = [];
  const stuck = Promise.withResolvers<string | undefined>();
  const probe = createIconProbe({
    discover: async (directory) => {
      scans.push(directory);
      if (directory === "/broken") throw new Error("unreadable");
      if (directory === "/stuck") return stuck.promise;
      return directory === "/icon" ? uri : undefined;
    },
    timeoutMs: 10,
  });
  try {
    for (let list = 0; list < 3; list++) {
      expect(await probe("/icon")).toBe(uri);
      expect(await probe("/plain")).toBeUndefined();
    }
    expect(scans).toEqual(["/icon", "/plain"]);
    await probe("/broken");
    await probe("/broken");
    expect(scans.filter((directory) => directory === "/broken")).toHaveLength(2);
    // A scan that runs out of time answers "none" for now, and its real answer is kept when it lands.
    expect(await probe("/stuck")).toBeUndefined();
    stuck.resolve(uri);
    await Bun.sleep(0);
    expect(await probe("/stuck")).toBe(uri);
    expect(scans.filter((directory) => directory === "/stuck")).toHaveLength(1);
  } finally {
    stuck.resolve(undefined);
  }
});
