// Cross-process lock for the app folder's nsh.json while a channel build swaps it.
// The gate runs the release-bundle check beside the harness job's Trustme web build; both swap
// packages/app/nsh.json to the Trustme manifest and put the original back. Holding this lock for the whole
// manifest-dependent build keeps one build from reading the other's manifest (a Hoorse build would bundle
// Trustme's code, a Trustme build would miss its condition).
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const WAIT_MS = 20 * 60_000;

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

// Beside the manifest the lock protects: the gate runs its jobs with different TMPDIRs, so a lock under
// tmpdir() would not be the same folder for the two builds.
function lockPath(appDir) {
  const key = createHash("sha256").update(resolve(appDir)).digest("hex").slice(0, 16);
  return join(appDir, `.nsh-manifest-lock-${key}`);
}

/** Takes the lock for the app folder's manifest; resolves to a handle whose release() removes it. */
export async function acquireManifestLock(appDir) {
  const path = lockPath(appDir);
  const token = `${process.pid}-${Math.random().toString(36).slice(2)}`;
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    try {
      mkdirSync(path);
      writeFileSync(join(path, "holder"), token);
      return {
        release() {
          try {
            if (readFileSync(join(path, "holder"), "utf8") === token)
              rmSync(path, { recursive: true, force: true });
          } catch {
            // Already gone, or a newer holder owns it; nothing of ours is left to release.
          }
        },
      };
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
    }
    try {
      const holder = readFileSync(join(path, "holder"), "utf8");
      const age = Date.now() - statSync(path).mtimeMs;
      // A holder that exited without releasing leaves the folder behind; a live holder is waited for.
      if (age > 2_000 && !alive(Number(holder.split("-")[0]))) {
        rmSync(path, { recursive: true, force: true });
        continue;
      }
    } catch {
      // The holder may still be writing the token, or a stale folder was just removed; retry.
    }
    if (Date.now() > deadline)
      throw new Error(`trustme/web: timed out waiting for the manifest lock ${path}`);
    await new Promise((wake) => setTimeout(wake, 100));
  }
}
