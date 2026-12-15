// A MachineMonitor over the fixture host's own Mac, read through its own route (machine.snapshot).
import type { ExtDaemon } from "../daemon";
import { MachineMonitor } from "./store";

export function ownMac(daemon: ExtDaemon, hostId = "local"): MachineMonitor {
  return new MachineMonitor(`host:${hostId}`, [{ serverId: hostId, remote: null }], (id) => (id === hostId ? daemon : null));
}
