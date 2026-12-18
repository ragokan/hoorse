/** What a shutdown log line says about this process. */
export function getProcessDiagnostics() {
  return {
    pid: process.pid,
    ppid: process.ppid,
    uptimeSeconds: Math.round(process.uptime() * 1000) / 1000,
    memory: process.memoryUsage(),
  };
}
