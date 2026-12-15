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
const ICON_SOURCE_TTL_MS = 10_000;
type Machine = NonNullable<ReturnType<typeof darwinMachine>>;
type Hardware = Pick<MachineSnapshot, "model" | "cores" | "uptime" | "memory" | "disk" | "swap">;
interface MachineReading {
  current: CpuBaseline;
  hardware: Hardware;
  load: MachineSnapshot["cpu"]["load"];
}
interface Sample {
  baseline: CpuBaseline;
  iconSources: Map<string, IconSource>;
  extensions: Map<string, string | null>;
}

/** One local machine read at a time, shared by every client connection in this daemon. */
export class LocalMachineSampler {
  private inFlight: Promise<MachineReading> | undefined;
  constructor(private readonly source: () => Machine | null = darwinMachine) {}

  machine(): Machine | null {
    return this.source();
  }

  sample(machine: Machine, previous: CpuBaseline | undefined): Promise<MachineReading> {
    if (!this.inFlight) {
      const reading = this.read(machine, previous);
      this.inFlight = reading;
      const clear = () => {
        if (this.inFlight === reading) this.inFlight = undefined;
      };
      reading.then(clear, clear);
    }
    return this.inFlight;
  }

  private read(machine: Machine, previous: CpuBaseline | undefined): Promise<MachineReading> {
    try {
      const current = machine.sampleCpu(previous);
      const hardware = machine.sampleHardware();
      const load = machine.loadAverage();
      return Promise.resolve({ current, hardware, load });
    } catch (error) {
      return Promise.reject(error);
    }
  }
}

const sharedMachineSampler = new LocalMachineSampler();

export class MachineConnection {
  private sample: Sample | undefined;
  private readonly iconSources = new Map<string, { source: IconSource | null; at: number }>();
  constructor(
    private readonly icons: MachineIconCache,
    private readonly now: () => number = () => performance.now(),
    private readonly sampler: LocalMachineSampler = sharedMachineSampler,
  ) {}

  private freshSample(): Sample | undefined {
    if (this.sample && this.now() - this.sample.baseline.at >= BASELINE_MS) this.sample = undefined;
    return this.sample;
  }

  private async iconSource(bundle: string, machine: Machine): Promise<IconSource | null> {
    const cached = this.iconSources.get(bundle);
    if (cached && this.now() - cached.at < ICON_SOURCE_TTL_MS) return cached.source;
    const source = await findIconSource(bundle, machine.bundleIconNames);
    this.iconSources.set(bundle, { source, at: this.now() });
    return source;
  }

  async snapshot(sort: MachineSort): Promise<MachineSnapshot | null> {
    const machine = this.sampler.machine();
    if (!machine) return null;
    const prior = this.freshSample();
    const previous = prior?.baseline;
    const { current, hardware, load } = await this.sampler.sample(machine, previous);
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
    const cpu = { ...deltas, load };
    const groups = await Promise.all(
      grouped.groups.map(async ({ bundle, ...group }) => {
        const source = bundle ? await this.iconSource(bundle, machine) : null;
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
