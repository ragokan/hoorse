import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, rename, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findIconSource, iconKey, MachineIconCache, MACHINE_ICON_RETRY } from "./icons.js";
import { removeAfter } from "../../../../test-utils/remove-after.js";

async function fixture(run: (home: string, bundle: string, resources: string) => Promise<void>) {
  const home = await mkdtemp(join(tmpdir(), "machine-icon-test-"));
  using _removal = removeAfter(home);
  const bundle = join(home, "Fixture.app");
  const resources = join(bundle, "Contents", "Resources");
  await mkdir(resources, { recursive: true });
  await run(home, bundle, resources);
}

test("resolves declared resources, rejects symlink escapes, and keys the actual file", async () => {
  await fixture(async (home, bundle, resources) => {
    await writeFile(join(home, "outside.icns"), "unrelated");
    await symlink(join(home, "outside.icns"), join(resources, "Escape.icns"));
    expect(await findIconSource(bundle, () => ["Escape", "NotHere"])).toBeNull();
    await writeFile(join(resources, "Assets.car"), "catalog fixture");
    const catalog = (await findIconSource(bundle, () => ["OnlyInCatalog"]))!;
    expect(catalog.kind).toBe("catalog");
    const newName = (await findIconSource(bundle, () => ["OtherCatalogIcon"]))!;
    expect(iconKey(newName)).not.toBe(iconKey(catalog));
    await writeFile(join(resources, "Icon.icns"), "icon one");
    const source = (await findIconSource(bundle, () => ["Icon"]))!;
    expect(source.kind).toBe("icns");
    const rootTime = (await stat(bundle)).mtimeMs;
    await writeFile(join(resources, "replacement"), "icon two");
    await rename(join(resources, "replacement"), join(resources, "Icon.icns"));
    expect((await stat(bundle)).mtimeMs).toBe(rootTime);
    expect(iconKey((await findIconSource(bundle, () => ["Icon"]))!)).not.toBe(iconKey(source));
  });
});

test.each([
  { entries: 2, bytes: 64 },
  { entries: 5, bytes: 8 },
])("bounds the persistent cache by entry and byte budgets (%o)", async (limits) => {
  await fixture(async (home, bundle, resources) => {
    const dir = join(home, "machine-icons");
    await mkdir(dir);
    await writeFile(join(dir, "0".repeat(64) + ".png"), ""); // an empty file is no icon
    const sources = [];
    for (const name of ["one", "two", "three"]) {
      await writeFile(join(resources, name + ".icns"), name);
      sources.push((await findIconSource(bundle, () => [name]))!);
    }
    let conversions = 0;
    const convert = async (_source: unknown, _scratch: string, output: string) => {
      conversions++;
      await writeFile(output, "icon");
      return true;
    };
    const cache = new MachineIconCache(home, limits, convert);
    const [a, b, c] = sources.map(iconKey);
    const first = await cache.get(a, sources[0]);
    const path = join(dir, a + ".png");
    const before = (await stat(path)).mtimeMs;
    await cache.get(b, sources[1]);
    expect(await cache.get(a, sources[0])).toEqual(first);
    expect((await stat(path)).mtimeMs).toBe(before);
    await cache.get(c, sources[2]);
    expect(conversions).toBe(3);
    expect((await readdir(dir)).sort()).toEqual([a + ".png", c + ".png"].sort());
    const reopened = new MachineIconCache(home, limits, convert);
    expect(await reopened.get(a, sources[0])).toEqual(first);
    expect(conversions).toBe(3);
  });
});

test("deduplicates conversion, caps concurrent keys, and retries a failed conversion", async () => {
  await fixture(async (home, bundle, resources) => {
    await writeFile(join(resources, "Icon.icns"), "icon");
    await writeFile(join(resources, "Other.icns"), "other");
    const source = (await findIconSource(bundle, () => ["Icon"]))!;
    const other = (await findIconSource(bundle, () => ["Other"]))!;
    const key = iconKey(source);
    const gate = Promise.withResolvers<void>();
    let calls = 0;
    const cache = new MachineIconCache(home, undefined, async (_, _scratch, output) => {
      if (++calls === 1) {
        await gate.promise;
        return false;
      }
      await writeFile(output, "icon");
      return true;
    });
    const a = cache.get(key, source);
    expect(cache.get(key, source)).toBe(a);
    expect(await cache.get(iconKey(other), other)).toEqual(MACHINE_ICON_RETRY);
    gate.resolve();
    expect(await a).toEqual(MACHINE_ICON_RETRY);
    expect(await readdir(join(home, "machine-icons"))).toEqual([]);
    expect(await cache.get(key, source)).toEqual({ png: "aWNvbg==" });
    expect(calls).toBe(2);
  });
});
