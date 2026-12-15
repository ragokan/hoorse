// Never retain argv or an arbitrary process-supplied name.
const COMMANDS = new Set([
  "opencode",
  "OpenCode",
  "bun",
  "node",
  "python",
  "python3",
  "ruby",
  "java",
]);
function listenerCommand(name: string): string {
  return COMMANDS.has(name) ? name : "other";
}
interface PortListener {
  pid: number;
  command: string;
}

/** Passive OS observation only. */
export async function loopbackListener(port: number): Promise<PortListener | undefined> {
  let output: string;
  try {
    const lsof = Bun.spawn(
      ["/usr/sbin/lsof", "-nP", "+c", "0", "-a", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fpcn"],
      { stdout: "pipe", stderr: "ignore", timeout: 2000 },
    );
    output = await new Response(lsof.stdout).text();
    if ((await lsof.exited) !== 0) throw new Error("lsof failed");
  } catch {
    // Missing lsof, insufficient process visibility and a racing exit leave the holder unknown.
    return undefined;
  }
  let pid = 0;
  let command = "other";
  for (const field of output.split("\n")) {
    if (field.startsWith("p")) {
      pid = Number(field.slice(1));
      command = "other";
    } else if (field.startsWith("c")) {
      const name = field.slice(1);
      command = listenerCommand(name);
    } else if (
      field.startsWith("n") &&
      [`127.0.0.1:${port}`, `[::1]:${port}`, `*:${port}`].includes(field.slice(1)) &&
      Number.isSafeInteger(pid) &&
      pid > 0
    )
      return { pid, command };
  }
  return undefined;
}
