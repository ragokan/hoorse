// Runs a build of Trustme's code in a copy of the app folder whose nsh.json is Trustme's manifest (scripts/channel.mjs
// trustme), so no build swaps the tracked packages/app/nsh.json in place. A swap was visible to everything that read the
// file meanwhile (a sweep file starting, the script checks), and a lock was what kept them apart.
//
// NSH takes the manifest, the assets and the crates it names from the directory the entry is in and refuses a file
// outside it, so the copy holds them (copy-on-write on APFS: milliseconds): everything in the app folder but what is
// made or installed there. node_modules and target are links to the real ones. The app imports its sibling packages
// by relative path (../../../../client/src) and resolves the workspace packages through the root's node_modules, so the
// copy sits in a temporary repository of links: the root's entries and packages/'s other folders, the real ones. It
// builds the bundle an in-place swap built: the same bundle.js, bytecode and app.json.
import {
  constants,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

/** Linked to the real folder, not copied: installed or built there, and large. */
const LINKED = new Set(["node_modules", "target"]);
/** Not in the copy: what builds make (.nsh is written by the jobs beside this one), and the manifest it replaces. */
const LEFT_OUT = new Set([".nsh", "artifacts", "nsh.json"]);

/** Calls `build(dir)` with the app folder `appDir` copied to `dir`, Trustme's manifest in its nsh.json; removes the copy after. */
export async function withTrustmeApp(appDir, build) {
  const app = realpathSync(appDir);
  const [packages, repository] = [dirname(app), dirname(dirname(app))];
  const root = mkdtempSync(join(tmpdir(), "trustme-app-"));
  try {
    for (const name of readdirSync(repository))
      if (name !== ".git" && name !== basename(packages))
        symlinkSync(join(repository, name), join(root, name));
    mkdirSync(join(root, basename(packages)));
    for (const name of readdirSync(packages))
      if (name !== basename(app))
        symlinkSync(join(packages, name), join(root, basename(packages), name));
    const dir = join(root, basename(packages), basename(app));
    mkdirSync(dir);
    for (const name of readdirSync(app)) {
      if (LEFT_OUT.has(name)) continue;
      const [from, to] = [join(app, name), join(dir, name)];
      if (LINKED.has(name)) symlinkSync(from, to);
      else cpSync(from, to, { recursive: true, mode: constants.COPYFILE_FICLONE });
    }
    const channel = await import(pathToFileURL(join(app, "scripts/channel.mjs")).href);
    const base = JSON.parse(readFileSync(join(app, "nsh.json"), "utf8"));
    const manifest = channel.channelManifest(base, "trustme");
    writeFileSync(join(dir, "nsh.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    return await build(dir);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
