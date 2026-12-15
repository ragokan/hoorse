/* eslint-disable hoorse/no-sync-io -- This dedicated pipe reader is not the daemon. */
import { appendFileSync, chmodSync, existsSync, mkdirSync, renameSync, statSync } from "node:fs";
import path from "node:path";
import {
  captureDiagnosticRecords,
  drainStdin,
  nativeDiagnostic,
  type DiagnosticMetadata,
} from "./diagnostic-records.js";

export const MANAGER_LOG_MAX_BYTES = 1024 * 1024;

function describeManagerOutput(record: string): DiagnosticMetadata | null {
  if (record.startsWith("[DaemonRunner] ")) return { kind: "lifecycle" };
  if (record.startsWith("Listening on ")) return { kind: "listening" };
  return nativeDiagnostic(record);
}

/** One bounded active file and one archive, both in a dedicated private directory. */
export function managerOutputWriter(home: string) {
  const directory = path.join(home, "manager-logs");
  const file = path.join(directory, "output.log");
  const archive = `${file}.1`;
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  chmodSync(directory, 0o700);
  for (const target of [file, archive]) if (existsSync(target)) chmodSync(target, 0o600);
  let bytes = existsSync(file) ? statSync(file).size : 0;
  return (fields: Record<string, unknown>) => {
    const record = `${JSON.stringify({ level: 30, time: Date.now(), pid: process.pid, module: "daemon-manager", ...fields })}\n`;
    const length = Buffer.byteLength(record);
    if (bytes + length > MANAGER_LOG_MAX_BYTES) {
      renameSync(file, archive);
      bytes = 0;
    }
    appendFileSync(file, record, { mode: 0o600 });
    bytes += length;
  };
}

export async function runManagerOutputCapture(home: string) {
  let destination: ReturnType<typeof managerOutputWriter> | undefined;
  try {
    destination = managerOutputWriter(home);
  } catch {
    /* Drain even when private logging is unavailable. */
  }
  const write = (fields: Record<string, unknown>) => {
    try {
      destination?.(fields);
    } catch {
      destination = undefined;
    }
  };
  const capture = captureDiagnosticRecords({
    code: "daemon.manager.output",
    secrets: [],
    budget: 64 * 1024,
    describe: describeManagerOutput,
    write,
  });
  await drainStdin(capture);
}
