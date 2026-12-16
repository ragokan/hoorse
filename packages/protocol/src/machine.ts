import "@hoorse/protocol/arktype.config";
import { type } from "arktype";

const machineSort = type("'memory' | 'cpu'");
export type MachineSort = typeof machineSort.infer;
const iconKey = type(/^[a-f0-9]{64}$/);
const count = type("number.integer >= 0 & number.safe");
const cpu = type("number >= 0 | null");
const processSchema = type({ pid: count, name: "string", cpu, memory: count });
const totals = type({ processCount: count, cpu, memory: count });
const groupSchema = totals.merge({
  id: "string",
  name: "string",
  iconKey: iconKey.or("null"),
  processes: processSchema.array().atMostLength(12),
});
export type MachineGroup = typeof groupSchema.infer;

const snapshot = type({
  model: "string",
  cores: count,
  uptime: count,
  cpu: {
    total: cpu,
    user: cpu,
    system: cpu,
    load: ["number", "number", "number"],
  },
  memory: { used: count, total: count, wired: count, compressed: count },
  disk: { used: count, total: count, free: count },
  swap: { used: count, total: count },
  groups: groupSchema.array().atMostLength(30),
  other: totals.merge({ groupCount: count }).or("null"),
  // Set when the apps' and processes' memory is each process's resident size, not the footprint
  // Activity Monitor shows: a Mac read over SSH that was too busy for top. An older app drops it.
  "residentMemory?": "true",
});
export type MachineSnapshot = typeof snapshot.infer;

export const MachineSnapshotRequest = type({
  type: "'machine.snapshot.request'",
  requestId: "string",
  sort: machineSort,
});
export const MachineSnapshotResponse = type({
  type: "'machine.snapshot.response'",
  payload: { requestId: "string", snapshot: snapshot.or("null") },
});
// A configured SSH destination: one argv element, never an option or shell text.
export const MACHINE_DESTINATION = /^[A-Za-z0-9_][A-Za-z0-9._@-]{0,254}$/;
const destination = type(MACHINE_DESTINATION);
// A hash of the Mac's hardware UUID, the same whichever daemon reads it.
const machineId = type(/^[a-f0-9]{32}$/);
const machineEntry = type({
  id: machineId.or("null"),
  name: "string <= 256",
  // Null for the daemon's own machine, else the destination to read it through.
  remote: destination.or("null"),
});
export type MachineEntry = typeof machineEntry.infer;

export const MachineListRequest = type({
  type: "'machine.list.request'",
  requestId: "string",
});
export const MachineListResponse = type({
  type: "'machine.list.response'",
  payload: { requestId: "string", machines: machineEntry.array().atMostLength(32) },
});
// A new request name, not a field on machine.snapshot.request: an older daemon would drop the
// field and answer with its own machine.
export const MachineRemoteSnapshotRequest = type({
  type: "'machine.remote.snapshot.request'",
  requestId: "string",
  remote: destination,
  sort: machineSort,
});
export const MachineRemoteSnapshotResponse = type({
  type: "'machine.remote.snapshot.response'",
  payload: {
    requestId: "string",
    snapshot: snapshot.or("null"),
    // Why there is no snapshot: the machine is offline, refused the key, or is not a Mac.
    reason: "string <= 512 | null",
  },
});
export const MachineIconRequest = type({
  type: "'machine.icon.request'",
  requestId: "string",
  key: iconKey,
});
const machineIconResult = type({
  png: "string <= 65536 | null",
  "retryable?": "true",
});
export type MachineIconResult = typeof machineIconResult.infer;
export const MachineIconResponse = type({
  type: "'machine.icon.response'",
  payload: machineIconResult.merge({ requestId: "string" }),
});
