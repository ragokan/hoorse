/** Whether `pid` names a process, without signalling it. `probe` lets a fixture use its captured kill. */
export function isProcessRunning(
  pid: number,
  probe: (pid: number, signal: number) => unknown = (id, signal) => process.kill(id, signal),
): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    probe(pid, 0);
    return true;
  } catch {
    return false;
  }
}
