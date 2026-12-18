// Node's async_hooks filesystem events are unavailable in Bun. Keep measurements
// of the Node daemon in its runtime while the surrounding tests run in Bun.
export async function runNodeFixture(source: string): Promise<string> {
  const child = Bun.spawn(
    ["node", "--conditions=source", "--import", "tsx", "--input-type=module", "--eval", source],
    {
      // tsx schedules filesystem cache cleanup after imports, which would count
      // as daemon IO in async_hooks measurements.
      env: { ...process.env, TSX_DISABLE_CACHE: "1" },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      timeout: 20_000,
    },
  );
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (stderr) process.stderr.write(stderr);
  if (exitCode !== 0)
    throw new Error(`Command failed: node ${source.slice(0, 80)}\n${stderr}`, { cause: exitCode });
  return stdout;
}
