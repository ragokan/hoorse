const units = ["B", "KB", "MB", "GB", "TB"];

export function machineBytes(bytes: number, precision?: number, base = 1024): string {
  const power = bytes
    ? Math.min(Math.floor(Math.log(bytes) / Math.log(base)), units.length - 1)
    : 0;
  const value = bytes / base ** power;
  return (
    value.toFixed(precision ?? (power >= 3 && value < 100 && !Number.isInteger(value) ? 1 : 0)) +
    " " +
    units[power]
  );
}

export function machineCpu(value: number | null, digits = 0): string {
  return value === null ? "—" : value.toFixed(digits) + "%";
}

export function machineUsage(used: number, total: number) {
  return total > 0 ? (100 * used) / total : 0;
}

export function machineUptime(seconds: number) {
  const days = Math.floor(seconds / 86400);
  const hours = String(Math.floor(seconds / 3600) % 24).padStart(2, "0");
  const minutes = String(Math.floor(seconds / 60) % 60).padStart(2, "0");
  const time = hours + ":" + minutes;
  if (!days) return time;
  return days + " " + (days === 1 ? "day" : "days") + ", " + time;
}
