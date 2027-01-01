// The Machine screen: Macs, not hosts. On wide viewports
// a borderless header 16 pt down (left and right groups 12 pt further in) with the title (`3xl` bold) and the machine
// controls; on compact viewports (< 600 pt) CompactHeader with the machine controls in a row below (padding 0×16, 8
// below). Machine chooser: SegmentedControl sm on wide viewports for up to three Macs with labels of 12 characters or
// fewer, else the Select field (sm) titled "Machines", whose rows name the hosts that read a Mac over SSH ("via …").
// The content scrolls (padding 0×16 on compact, 0×24 on wide, 32 below, gap 24): an alert, the spinner, or the
// metadata line, the rings and the apps. Only online hosts count, and each is asked for its Macs (`machine.list`)
// when Machine shows; a Mac two hosts read shows once (mergeMachines). It reads `machine.snapshot` or
// `machine.remote.snapshot` every 3 s while shown and actively visible, through the first route that answers.
import { cleanup, computed, effect, signal, untracked, View } from "nsh";
import type { MachineSnapshot } from "@hoorse/protocol/machine";
import {
  appActivelyVisible,
  CompactHeader,
  isCompact,
  pollWhileAppDataActive,
  usePageShown,
  ScreenHeader,
  SidebarMenuToggle,
  whileAppDataActive,
} from "../../app";
import { useCore } from "../../core";
import {
  extDaemon,
  listHostMachines,
  machineBytes,
  machineListings,
  MachineMonitor,
  machineUptime,
  mergeMachines,
  type MachineChoice,
  type MachineDaemons,
  type MachineRoute,
} from "../../core/ext";
import { Alert, BookTextProvider, ScrollArea, SegmentedControl, Select, Spinner, UiText } from "../../ui";
import { hostLabel } from "../hosts";
import { MachineApps } from "./apps";
import { MachineRings } from "./rings";

// The selector's top side takes the whole 4 pt gap under the header's Open menu (C4): 42 on touch.
export const MACHINE_SELECTOR_HIT_SLOP = { top: 4, bottom: 6 } as const;

export function MachineScreen() {
  const core = useCore();
  const selected = signal<string | null>(null);
  const hosts = () => core.hosts().filter((host) => host.link.status() === "online");
  const daemons: MachineDaemons = (serverId) => {
    const host = core.host(serverId);
    return host ? extDaemon(host) : null;
  };
  // useMachineListings: each online host is asked for its Macs whenever Machine gains focus (the app actively
  // visible) or the online hosts change. A lost connection keeps the last list.
  const serverIds = computed(() => hosts().map((host) => host.id).join("\n"));
  effect(() => {
    const ids = serverIds();
    if (!appActivelyVisible() || !ids) return;
    untracked(() => listHostMachines(ids.split("\n"), daemons));
  });
  const machines = computed(() =>
    mergeMachines(
      hosts().map((host) => ({ serverId: host.id, label: hostLabel(host), machines: machineListings().get(host.id) ?? null })),
    ),
  );
  const machine = () => machines().find(({ keys }) => keys.includes(selected() ?? "")) ?? machines()[0];
  const labels = computed(() => new Map(hosts().map((host) => [host.id, hostLabel(host)] as const)));
  // The source keys MachineHost by the machine: a new machine starts a new view (its own sort and polling).
  return (
    <BookTextProvider>
    <View class="flex-1 bg-surface0" testID="machine-screen">
      <Each of={[machine()?.key ?? ""]} key={(key) => key}>
        {(key) => (
          <MachineHost
            machine={machines().find((candidate) => candidate.key === key())}
            machines={machines()}
            labels={labels()}
            daemons={daemons}
            onSelect={(next) => selected.set(next)}
          />
        )}
      </Each>
    </View>
    </BookTextProvider>
  );
}

function MachineHost(props: {
  machine: MachineChoice | undefined;
  machines: readonly MachineChoice[];
  labels: ReadonlyMap<string, string>;
  daemons: MachineDaemons;
  onSelect: (key: string) => void;
}) {
  const shown = usePageShown();
  const initial = untracked(() => props.machine);
  const monitor = initial ? new MachineMonitor(initial.key, initial.routes, untracked(() => props.daemons)) : null;
  if (monitor) {
    // The routes change as hosts list the machine or go offline: polling starts again on them.
    effect(() => {
      const routes = props.machine?.routes;
      if (routes) untracked(() => monitor.setRoutes(routes));
    });
    // The view drives the monitor's reads: every 3 s while the user works in the app and sees this page
    // (none under Settings).
    const watching = { actively: true, when: shown };
    cleanup(monitor.start({ poll: (read, ms) => pollWhileAppDataActive(read, ms, watching) }));
    // The source starts polling again on each return (useFocusEffect on visibility): a read at once, even
    // within the 3 s or after polling stopped. It joins the poll's own first read.
    whileAppDataActive(() => monitor.resume(), watching);
  }
  const reading = () => monitor?.reading() ?? ({ kind: "loading" } as const);
  const snapshot = (): MachineSnapshot | null => {
    const current = reading();
    return "snapshot" in current ? current.snapshot : null;
  };
  const route = (): MachineRoute => {
    const current = reading();
    return "route" in current ? current.route : { serverId: "", remote: null };
  };
  const via = () => (route().remote ? " · via " + props.labels.get(route().serverId) : "");
  const machineControls = () => (
    <If when={props.machine}>
      {(machine) => (
        <View class="flex-row flex-wrap items-center gap-2" testID="machine-host-controls">
          <MachineChooser
            compact={isCompact()}
            machines={props.machines}
            labels={props.labels}
            selected={machine().key}
            onSelect={props.onSelect}
          />
          <If when={reading().kind === "live"}>
            <View class="flex-row items-center gap-1" testID="machine-live">
              <View class="size-[7px] rounded-(--radius-round) bg-status-dot-success" />
              <UiText size="sm" color="foreground-muted">
                {`Live · every 3 s${via()}`}
              </UiText>
            </View>
          </If>
        </View>
      )}
    </If>
  );
  const offline = () => {
    const current = reading();
    return current.kind === "offline" ? current : null;
  };
  return (
    <View class="flex-1" testID="machine-host">
      <If
        when={isCompact()}
        else={
          <View class="pt-4">
            <ScreenHeader
              borderless
              leftClass="pl-3"
              rightClass="pr-3"
              testID="machine-header"
              left={
                <>
                  <SidebarMenuToggle />
                  <UiText size="3xl" weight="bold" numberOfLines={1} class="min-w-0 shrink" testID="machine-title">
                    Machine
                  </UiText>
                </>
              }
              right={machineControls()}
            />
          </View>
        }
      >
        <CompactHeader navigation="menu" title="Machine" titleTestID="machine-title" />
        <If when={props.machine}>
          <View class="px-4 pb-2" testID="machine-compact-host-row">
            {machineControls()}
          </View>
        </If>
      </If>
      <ScrollArea class="flex-1" contentClass="gap-6 px-4 pb-8 md:px-6" testID="machine-content">
        <If when={!props.machine}>
          <Alert description="Connect a host to see Machine" variant="info" testID="machine-no-host" />
        </If>
        <If when={props.machine && reading().kind === "loading"}>
          <View class="items-center" testID="machine-loading">
            <Spinner color="foreground-muted" />
          </View>
        </If>
        <If when={reading().kind === "unsupported"}>
          <Alert description="Machine is available on macOS hosts" variant="info" testID="machine-unsupported" />
        </If>
        <If when={props.machine && offline()}>
          {(current) => (
            <Alert
              testID="machine-offline"
              title={`${props.machine?.label ?? ""} is offline`}
              // Each host that tried, and why it couldn't read the machine.
              description={current()
                .reasons.map((entry) => props.labels.get(entry.route.serverId) + ": " + entry.reason)
                .join("\n")}
              variant="warning"
            />
          )}
        </If>
        <If when={reading().kind === "error"}>
          <Alert description="Could not read Machine data. Retrying…" variant="warning" testID="machine-error" />
        </If>
        <If when={snapshot()}>
          {(current) => (
            <>
              <UiText size="sm" color="foreground-muted" testID="machine-metadata">
                {`${current().model} · ${current().cores} cores · ${machineBytes(current().memory.total)} · up ${machineUptime(current().uptime)}`}
              </UiText>
              <MachineRings snapshot={current()} />
              <MachineApps
                snapshot={current()}
                sort={monitor!.sort()}
                onSort={(sort) => monitor!.setSort(sort)}
                icons={monitor!.icons()}
              />
            </>
          )}
        </If>
      </ScrollArea>
    </View>
  );
}

function MachineChooser(props: {
  compact: boolean;
  machines: readonly MachineChoice[];
  labels: ReadonlyMap<string, string>;
  selected: string;
  onSelect: (key: string) => void;
}) {
  const segmented = () => !props.compact && props.machines.length <= 3 && props.machines.every(({ label }) => label.length <= 12);
  const options = () =>
    props.machines.map(({ key, label, routes }) => {
      const readers = routes.map(({ serverId }) => props.labels.get(serverId)).join(", ");
      const description = routes[0]!.remote === null ? undefined : "via " + readers;
      return { value: key, label, description, testID: `machine-option-${key}` };
    });
  return (
    <If
      when={segmented()}
      else={
        <Select
          size="sm"
          accessibilityLabel="Machine"
          title="Machines"
          value={props.selected}
          options={options()}
          onChange={props.onSelect}
          placeholder="Machine"
          // The header's Open menu ends 4 pt above the selector and has no slop there: the selector's top side reaches the
          // gap's full 4 pt (C4), so the selector is 42 on touch.
          hitSlop={MACHINE_SELECTOR_HIT_SLOP}
          emptyText="No machines"
          testID="machine-selector"
        />
      }
    >
      <SegmentedControl
        testID="machine-selector"
        size="sm"
        value={props.selected}
        onChange={props.onSelect}
        options={props.machines.map(({ key, label }) => ({ value: key, label, testID: `machine-option-${key}` }))}
      />
    </If>
  );
}
