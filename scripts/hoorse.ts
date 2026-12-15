async function main(): Promise<void> {
  const role = process.argv[2];
  if (role === "--hoorse-role=daemon" || role === "--hoorse-role=manager-output") {
    process.argv.splice(2, 1);
    if (role === "--hoorse-role=daemon") {
      await import("../packages/server/src/server/daemon-process.ts");
    } else {
      await import("../packages/server/scripts/manager-output-entrypoint.ts");
    }
  } else {
    const { runCli } = await import("../packages/cli/src/run.ts");
    process.exitCode = await runCli(process.argv.slice(2));
  }
}

void main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  process.exitCode = 1;
});
