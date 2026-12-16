// Dev entry for the Machine feature: the shell over the fixture Core with the ext fixtures (a live
// snapshot of four app groups on "studio"; "Build box" is offline, so it is not offered).
//   nsh build src/features/machine/dev/Entry.tsx -o .nsh/machine-out
//   nsh test src/features/machine/dev/machine.test.tsx
// Storage "@hoorse:dev/machine-mode": "live" (default), "loading" (never answers), "slow" (answers after 2 s),
//   "unsupported" or "error".
// Storage "@hoorse:dev/machine-list": "delayed" (machine.list answers after 3 s on every host) or "error"
//   (every host list fails); absent answers at once.
// Storage "@hoorse:dev/machine-hosts": "none" takes "studio" offline too; "two" keeps "Build box" online;
//   "saved-order" puts "Build box" ahead of "studio" in saved order (both online);
//   "long" also names it "Build box (staging)", past the segmented control's 12 characters, so the header
//   offers the machine list (Select).
// Remote Macs (`machine.list`, `machine.remote.snapshot`), both hosts online, Build box's own Mac a
// "MacBook Air (M3)": "remote": each host also reads "devbox" over SSH; studio can't reach it, Build box reads
//   it ("Mac mini (M6)", no app icons, as a remote read has none); "remote-offline": neither reaches it;
//   "remote-timeout": both answer after 1.5 s that devbox timed out; "remote-hung": neither ever answers; "remote-resident": as "remote", with
//   resident sizes for the memory figures.
//   Remote reads count per host in Storage "@hoorse:dev/machine-remote-reads" ({"local": n, "buildbox": n}),
//   and `machine.list` asks in "@hoorse:dev/machine-lists".
// Storage "@hoorse:dev/machine-groups": a number of extra app groups (the list shows 15 at first).
// Each `machine.snapshot` read on studio counts in Storage "@hoorse:dev/machine-reads".
// Storage "@hoorse:dev/machine-churn": "one" (with machine-groups) changes the CPU of app "g_extra_0" on each read
// from the third on; every other app is an equal group (a new object with the same id) on each read.
import { effect, mount, Storage, untracked } from "nsh";
import type { MachineSnapshot, MachineSort } from "@hoorse/protocol/machine";
import type { FakeExtDaemon } from "../../../core/ext/fixtures";
import { navigate, HoorseApp, route } from "../../../app";
import { createFixtureCore, fixtureLink } from "../../../core/fixtures";
import { extFixture, fixtureMachineSnapshot, withExtFixtures } from "../../../core/ext/fixtures";
import { registerMachineFeature } from "..";

export const MODE_KEY = "@hoorse:dev/machine-mode";
export const HOSTS_KEY = "@hoorse:dev/machine-hosts";
export const GROUPS_KEY = "@hoorse:dev/machine-groups";
export const READS_KEY = "@hoorse:dev/machine-reads";
export const REMOTE_READS_KEY = "@hoorse:dev/machine-remote-reads";
export const LISTS_KEY = "@hoorse:dev/machine-lists";
export const LIST_KEY = "@hoorse:dev/machine-list";
export const CHURN_KEY = "@hoorse:dev/machine-churn";
/** devbox's machine ID, as both hosts list it. */
export const DEVBOX_ID = "d".repeat(32);
export const TIMED_OUT = "Cannot reach devbox: connection timed out";
export const REFUSED = "devbox refused this Mac's SSH key";
const REMOTE_MODES = ["remote", "remote-offline", "remote-timeout", "remote-hung", "remote-resident"];

registerMachineFeature();

function DevRouter() {
  let done = false;
  effect(() => {
    if (done || route().kind === "startup") return;
    done = true;
    untracked(() => navigate({ kind: "machine" }));
  });
  return null;
}

/** Counts each host's calls in a Storage record ({"<host>": n}). */
function counter(key: string) {
  const counts: Record<string, number> = {};
  return (hostId: string) => {
    counts[hostId] = (counts[hostId] ?? 0) + 1;
    void Storage.setItem(key, JSON.stringify(counts));
  };
}

/** The remote modes: both hosts list devbox (`machine.list`) and read it over SSH, as `hosts` says. */
function readDevbox(hosts: string, local: FakeExtDaemon, box: FakeExtDaemon) {
  const remoteRead = counter(REMOTE_READS_KEY);
  const listed = counter(LISTS_KEY);
  const devbox = { ...fixtureMachineSnapshot("memory"), model: "Mac mini (M6)" };
  for (const [hostId, daemon] of [["local", local], ["buildbox", box]] as const) {
    const list = daemon.listMachines.bind(daemon);
    daemon.listMachines = () => {
      listed(hostId);
      return list();
    };
    const read = daemon.getRemoteMachineSnapshot.bind(daemon);
    daemon.getRemoteMachineSnapshot = async (remote, sort) => {
      remoteRead(hostId);
      // A Mac that doesn't answer in time: the daemon says so after its own wait.
      if (hosts === "remote-timeout") await new Promise<void>((done) => setTimeout(done, 1_500));
      if (hosts === "remote-hung") return new Promise<never>(() => {});
      return read(remote, sort);
    };
  }
  local.machines = [...(local.machines as never[]), { id: DEVBOX_ID, name: "devbox", remote: "devbox" }];
  const reached = {
    snapshot: {
      ...devbox,
      groups: devbox.groups.map((group) => ({ ...group, iconKey: null })),
      ...(hosts === "remote-resident" ? { residentMemory: true as const } : {}),
    },
    reason: null,
  };
  local.remoteMachines.set("devbox", { snapshot: null, reason: TIMED_OUT });
  box.machines = [...(box.machines as never[]), { id: DEVBOX_ID, name: "devbox", remote: "devbox" }];
  box.remoteMachines.set("devbox", hosts === "remote-offline" ? { snapshot: null, reason: REFUSED } : hosts === "remote-timeout" ? { snapshot: null, reason: TIMED_OUT } : reached);
  const own = box.getMachineSnapshot.bind(box);
  box.getMachineSnapshot = async (sort: MachineSort) => {
    const result = await own(sort);
    return result.kind === "snapshot" && result.snapshot ? { ...result, snapshot: { ...result.snapshot, model: "MacBook Air (M3)" } } : result;
  };
}

function withExtraGroups(snapshot: MachineSnapshot, extra: number): MachineSnapshot {
  const groups = [...snapshot.groups];
  for (let index = 0; index < extra; index++)
    groups.push({ id: `g_extra_${index}`, name: `Helper ${index + 1}`, iconKey: null, processCount: 1, cpu: 0.1, memory: 10_000_000 - index, processes: [] });
  return { ...snapshot, groups };
}

void Promise.all([Storage.getItem(MODE_KEY), Storage.getItem(HOSTS_KEY), Storage.getItem(GROUPS_KEY), Storage.getItem(LIST_KEY), Storage.getItem(CHURN_KEY)])
  .catch(() => [null, null, null, null, null] as const)
  .then(([mode, hosts, groups, list, churn]) => {
    const core = createFixtureCore();
    const fixtures = withExtFixtures(core);
    if (list === "delayed") for (const fixture of fixtures.values()) fixture.daemon.listDelayMs = 3_000;
    if (list === "error") for (const fixture of fixtures.values()) fixture.daemon.machines = "error";
    const daemon = extFixture(core).daemon;
    if (mode === "unsupported" || mode === "error") daemon.machineMode = mode;
    const extra = Number(groups ?? 0);
    const read = daemon.getMachineSnapshot.bind(daemon);
    let reads = 0;
    daemon.getMachineSnapshot = async (sort: MachineSort) => {
      void Storage.setItem(READS_KEY, String(++reads));
      if (mode === "loading") return new Promise(() => {});
      if (mode === "slow") await new Promise<void>((done) => setTimeout(done, 2_000));
      const result = await read(sort);
      if (extra <= 0 || result.kind !== "snapshot" || !result.snapshot) return result;
      const snapshot = withExtraGroups(fixtureMachineSnapshot(sort), extra);
      const changed = snapshot.groups.find((group) => group.id === "g_extra_0");
      if (churn === "one" && reads >= 3 && changed) changed.cpu = 5 + reads;
      return { ...result, snapshot };
    };
    if (hosts === "none") setTimeout(() => fixtureLink(core).setStatus("offline"), 0);
    if (hosts === "two" || hosts === "long" || hosts === "saved-order" || REMOTE_MODES.includes(hosts ?? "")) {
      withExtFixtures(core);
      if (REMOTE_MODES.includes(hosts!)) readDevbox(hosts!, daemon, extFixture(core, "buildbox").daemon);
      // The fixture's entry is a plain object: the name is read when the header draws.
      if (hosts === "long") core.host("buildbox")!.entry().label = "Build box (staging)";
      setTimeout(() => fixtureLink(core, "buildbox").setStatus("online"), 50);
    }
    const shownCore =
      hosts === "saved-order"
        ? { ...core, hosts: () => [...core.hosts()].reverse() }
        : core;
    mount(() => (
      <HoorseApp core={shownCore}>
        <DevRouter />
      </HoorseApp>
    ));
  });
