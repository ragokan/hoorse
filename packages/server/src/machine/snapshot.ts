import { hostname } from "node:os";
import type { MachineEntry, MachineSnapshot, MachineSort } from "@hoorse/protocol/machine";
import {
  findIconSource,
  iconKey,
  MACHINE_ICON_RETRY,
  type IconSource,
  type MachineIconCache,
} from "./icons.js";
import { darwinMachine } from "./darwin.js";
import { cpuDelta, groupProcesses, type CpuBaseline } from "./grouping.js";
import { machineId } from "./remote.js";

/** This daemon's own machine, as `machine.list` names it. */
export function localMachine(): MachineEntry {
  const uuid = darwinMachine()?.hardwareUuid();
  return {
    id: uuid ? machineId(uuid) : null,
    name: hostname().replace(/\.local$/, ""),
    remote: null,
  };
}

const BASELINE_MS = 10_000;
interface Sample {
  baseline: CpuBaseline;
  iconSources: Map<string, IconSource>;
  extensions: Map<string, string | null>;
}

export class MachineConnection {
  private sample: Sample | undefined;
  constructor(private readonly icons: MachineIconCache) {}

  private freshSample(): Sample | undefined {
    if (this.sample && performance.now() - this.sample.baseline.at >= BASELINE_MS)
      this.sample = undefined;
    return this.sample;
  }

  async snapshot(sort: MachineSort): Promise<MachineSnapshot | null> {
    const machine = darwinMachine();
    if (!machine) return null;
    const prior = this.freshSample();
    const previous = prior?.baseline;
    const current = machine.sampleCpu(previous);
    const hardware = machine.sampleHardware();
    const deltas = cpuDelta(current.ticks, previous?.ticks);
    const iconSources = new Map<string, IconSource>();
    const extensions = new Map<string, string | null>();
    const grouped = groupProcesses({
      current,
      previous,
      sort,
      timebase: machine.timebase,
      extensionOwner: (id) => {
        const owner = prior?.extensions.get(id);
        const bundle = owner === undefined ? machine.extensionOwner(id) : owner;
        extensions.set(id, bundle);
        return bundle;
      },
    });
    // Install the baseline before asynchronous bundle stats so overlapping requests use the newest CPU sample.
    this.sample = { baseline: current, iconSources, extensions };
    const cpu = { ...deltas, load: machine.loadAverage() };
    const groups = await Promise.all(
      grouped.groups.map(async ({ bundle, ...group }) => {
        const source = bundle ? await findIconSource(bundle, machine.bundleIconNames) : null;
        if (!source) return { ...group, iconKey: null };
        const key = iconKey(source);
        iconSources.set(key, source);
        return { ...group, iconKey: key };
      }),
    );
    return { ...hardware, cpu, groups, other: grouped.other };
  }

  icon(key: string) {
    const source = this.freshSample()?.iconSources.get(key);
    return source ? this.icons.get(key, source) : MACHINE_ICON_RETRY;
  }
}
