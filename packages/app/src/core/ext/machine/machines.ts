// The Machine tab's list of Macs.
import type { MachineEntry } from "@hoorse/protocol/machine";

/** One way to read a machine: a host's own (remote null), or one it reads over SSH. */
export interface MachineRoute {
  serverId: string;
  remote: string | null;
}

export interface MachineChoice {
  /** Stable while the machine is listed, whichever route it prefers. */
  key: string;
  /** Every key that selects this machine, so a selection survives a merge. */
  keys: string[];
  label: string;
  /** The machine's own host first, then the hosts that read it over SSH, in saved order. */
  routes: MachineRoute[];
}

export interface HostListing {
  serverId: string;
  label: string;
  /** Null until the host answers (pending, or its list failed): its own machine only, under its saved label. */
  machines: MachineEntry[] | null;
}

function routeKey({ serverId, remote }: MachineRoute): string {
  return remote === null ? "host:" + serverId : "ssh:" + serverId + "/" + remote;
}

/** "dev@BuildBox.local" and "buildbox" name the same machine. */
function nameKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/^[^@]*@/, "")
    .replace(/\.local$/, "");
}

/**
 * The Machine tab's list: each machine once, however many hosts read it. Hosts' own machines
 * come first in saved order, then machines only SSH reaches.
 */
export function mergeMachines(hosts: readonly HostListing[]): MachineChoice[] {
  const merged: { id: string | null; names: Set<string>; label: string; routes: MachineRoute[] }[] = [];
  for (const own of [true, false])
    for (const { serverId, label, machines } of hosts)
      for (const { id, name, remote } of machines ?? [{ id: null, name: label, remote: null }]) {
        if ((remote === null) !== own) continue;
        const names = (own ? [label, name] : [name]).map(nameKey);
        const route = { serverId, remote };
        // Without an ID on both sides (a null listing's synthesized own machine, or a machine
        // its host couldn't reach yet, listed with no ID), the names are the only evidence.
        const machine = merged.find((other) =>
          other.id && id ? other.id === id : names.some((key) => other.names.has(key)),
        );
        if (!machine) {
          merged.push({ id, names: new Set(names), label: own ? label : name, routes: [route] });
          continue;
        }
        machine.id ??= id;
        for (const key of names) machine.names.add(key);
        machine.routes.push(route);
      }
  return merged.map(({ id, label, routes }) => {
    const keys = [...routes.map(routeKey), ...(id ? ["id:" + id] : [])];
    // Only a machine with its own host has that host's route first.
    const key = routes[0]!.remote === null || !id ? keys[0]! : "id:" + id;
    return { key, keys, label, routes };
  });
}
