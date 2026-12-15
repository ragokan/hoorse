// Fails when a packaged app's native code still has a test fake (native/fakes-build.rs leaves them out of packages, but
// only while NSH keeps building packages with a profile it names `runner` or `web`).
//   node scripts/check-package-fakes.mjs <Hoorse.app | app.apk>...
// A macOS or iOS app is checked by its executable, an APK by its lib/*/libnsh.so.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** Text only a fake has (its error messages, in each crate's src/fake.rs), which a linked fake keeps in its binary. */
export const FAKE_MARKS = ["runDaemon needs a home", "(it has `items`)"];

export const fakesIn = (binary) => FAKE_MARKS.filter((mark) => binary.includes(mark));

function binaryOf(path) {
  if (path.endsWith(".apk")) return execFileSync("unzip", ["-p", path, "lib/*/libnsh.so"], { maxBuffer: 2 ** 31 - 1 });
  const macos = existsSync(join(path, "Contents")); // an iOS app keeps its Info.plist and executable at the top
  const info = join(path, macos ? "Contents/Info.plist" : "Info.plist");
  const exe = execFileSync("plutil", ["-extract", "CFBundleExecutable", "raw", "-o", "-", info]).toString().trim();
  return readFileSync(join(path, macos ? "Contents/MacOS" : "", exe));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const path of process.argv.slice(2)) {
    const found = fakesIn(binaryOf(path));
    if (found.length) {
      console.error(`${path} has test fakes (${found.map((mark) => JSON.stringify(mark)).join(", ")}): native/fakes-build.rs did not leave them out`);
      process.exit(1);
    }
    console.log(`${path}: no test fakes`);
  }
}
