// The processes a harness test starts, by PID.

export function alive(pid: number): boolean {
  fixturePID(pid);
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ESRCH") return false;
    throw error;
  }
}

export function fixturePID(value: string | number): number {
  const pid = Number(value);
  if (!Number.isSafeInteger(pid) || pid <= 1) throw new Error("Invalid fixture PID");
  return pid;
}
