import { expect, test } from "bun:test";
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { withTrustmeApp } from "./trustme-app.mjs";

const app = join(import.meta.dir, "../../packages/app");
const manifest = (dir: string) => JSON.parse(readFileSync(join(dir, "nsh.json"), "utf8"));
// Each copy clones the app folder and links node_modules: 0.3 s alone, over Bun's default 5 s on a gate
// with parallel workers (two at once took 5.3 s there). The work is real, so the cases get room.
const COPY_TIMEOUT_MS = 60_000;

test(
  "a build of Trustme's code runs in a copy with Trustme's manifest and leaves the app's nsh.json alone",
  async () => {
    const before = readFileSync(join(app, "nsh.json"));
    let seen = "";
    await withTrustmeApp(app, (dir) => {
      seen = dir;
      // While the build runs, the app's own manifest is still Hoorse's: a sweep file or a script check starting now reads it.
      expect(readFileSync(join(app, "nsh.json")).equals(before)).toBe(true);
      expect(manifest(dir)).toMatchObject({ name: "Trustme", id: "com.ragokan.trustme.nsh" });
      expect(manifest(dir).resolve.conditions).toContain("hoorse-trustme");
      // The app's own files are there, copied (not linked) so that NSH finds them inside the app's directory.
      expect(lstatSync(join(dir, "assets")).isDirectory()).toBe(true);
      expect(lstatSync(join(dir, "src")).isSymbolicLink()).toBe(false);
      expect(existsSync(join(dir, "src/trustme/index.ts"))).toBe(true);
      // Installed or made in the real folder: linked, not copied.
      for (const name of ["node_modules"])
        expect(realpathSync(join(dir, name))).toBe(realpathSync(join(app, name)));
      // The sibling packages the app imports by relative path (../../../../client/src) sit beside it.
      expect(existsSync(join(dir, "../client/src"))).toBe(true);
      // And the root's node_modules, where the workspace packages resolve (@hoorse/protocol).
      expect(existsSync(join(dir, "../../node_modules/@hoorse/protocol/package.json"))).toBe(true);
      expect(existsSync(join(dir, "../../.git"))).toBe(false);
      // What builds write there stays out.
      expect(existsSync(join(dir, ".nsh"))).toBe(false);
    });
    expect(existsSync(seen)).toBe(false);
    expect(readFileSync(join(app, "nsh.json")).equals(before)).toBe(true);
  },
  COPY_TIMEOUT_MS,
);

test(
  "the copy goes, and the app's manifest stays, when the build throws",
  async () => {
    const before = readFileSync(join(app, "nsh.json"));
    let seen = "";
    await expect(
      withTrustmeApp(app, (dir) => {
        seen = dir;
        throw new Error("the build failed");
      }),
    ).rejects.toThrow("the build failed");
    expect(existsSync(seen)).toBe(false);
    expect(readFileSync(join(app, "nsh.json")).equals(before)).toBe(true);
  },
  COPY_TIMEOUT_MS,
);

test(
  "two builds at once do not see each other's folder",
  async () => {
    const dirs = await Promise.all([1, 2].map(() => withTrustmeApp(app, async (dir) => dir)));
    expect(dirs[0]).not.toBe(dirs[1]);
  },
  COPY_TIMEOUT_MS,
);
