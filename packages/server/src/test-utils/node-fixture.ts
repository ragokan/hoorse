import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

// Node's async_hooks filesystem events are unavailable in Bun. Keep measurements
// of the Node daemon in its runtime while the surrounding tests run in Bun.
export async function runNodeFixture(source: string): Promise<string> {
  const { stdout, stderr } = await execFileAsync(
    "node",
    ["--conditions=source", "--import", "tsx", "--input-type=module", "--eval", source],
    // tsx schedules filesystem cache cleanup after imports, which would count
    // as daemon IO in async_hooks measurements.
    { timeout: 20_000, env: { ...process.env, TSX_DISABLE_CACHE: "1" } },
  );
  if (stderr) process.stderr.write(stderr);
  return stdout;
}
