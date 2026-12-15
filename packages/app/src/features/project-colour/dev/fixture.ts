// The project-colour fixture: two online hosts that each list a project named Rendair, the local host in
// two directories, with one Rendair chat pinned and one done. Used by the sidebar and Host settings dev
// entries (scenario "project-colour" / storage "two-hosts") so a colour can be compared across pinned and
// grouped rows, across hosts and across directories.
import { coreFromStores, HostStore, SidebarPrefs } from "../../../core";
import { buildFixture, buildRemoteFixture, FakeLink, FakeTransport, fixtureIds, type FixtureSnapshot } from "../../../core/fixtures";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

function withRendair(now: number): { local: FixtureSnapshot; remote: FixtureSnapshot } {
  const local = buildFixture(now);
  const remote = buildRemoteFixture(now);
  const t = (ago: number) => now - ago;
  const localFolder = "/Users/demo/code/rendair";
  const otherFolder = "/Users/demo/code/rendair-other";
  const remoteFolder = "/home/ci/rendair";
  const idle = local.sessions.find((session) => session.id === fixtureIds.idle)!;
  const done = local.sessions.find((session) => session.id === fixtureIds.done)!;
  const remoteIdle = remote.sessions[0]!;
  local.projects.push(
    {
      id: "prj_rendair",
      canonical: localFolder,
      vcs: "git",
      name: "Rendair",
      time: { created: t(30 * DAY), updated: t(10 * MIN), active: t(10 * MIN) },
      sandboxes: [],
    },
    {
      id: "prj_rendair_other",
      canonical: otherFolder,
      vcs: "git",
      name: "Rendair",
      time: { created: t(20 * DAY), updated: t(20 * MIN), active: t(20 * MIN) },
      sandboxes: [],
    },
  );
  local.sessions.push(
    { ...idle, id: "ses_pc_pinned", projectID: "prj_rendair", title: "Pin the Rendair palette", location: { directory: localFolder } },
    { ...done, id: "ses_pc_done", projectID: "prj_rendair", title: "Finish the Rendair tile", location: { directory: localFolder } },
    { ...idle, id: "ses_pc_copy", projectID: "prj_rendair_other", title: "Rendair in another folder", location: { directory: otherFolder } },
  );
  local.pins = [{ sessionID: "ses_pc_pinned", pinnedAt: t(60_000) }];
  local.done.push({ sessionID: "ses_pc_done", stay: local.done[0]!.stay });
  remote.projects.push({
    id: "prj_rendair_remote",
    canonical: remoteFolder,
    vcs: "git",
    name: "Rendair",
    time: { created: t(30 * DAY), updated: t(30 * MIN), active: t(30 * MIN) },
    sandboxes: [],
  });
  remote.sessions.push({ ...remoteIdle, id: "ses_pc_remote", projectID: "prj_rendair_remote", title: "Rendair on the build box", location: { directory: remoteFolder } });
  return { local, remote };
}

/** A Core whose local host and Build box are both online and each list a project named Rendair. */
export function projectColourCore(options: { streamDelayMs?: number } = {}) {
  const now = Date.now();
  const { local, remote } = withRendair(now);
  const localTransport = new FakeTransport(local, { streamDelayMs: options.streamDelayMs ?? 1 });
  const remoteTransport = new FakeTransport(remote, { streamDelayMs: options.streamDelayMs ?? 1, serverId: "srv_fixture_remote" });
  const localEntry = { id: "local", kind: "local" as const, label: "studio", url: "ws://127.0.0.1:3737/ws" };
  const remoteEntry = { id: "buildbox", kind: "remote" as const, label: "Build box", url: "ws://buildbox.local:3737/ws" };
  return coreFromStores({
    stores: [
      new HostStore("local", () => localEntry, new FakeLink(localTransport, { hostname: "studio", localServerId: localTransport.serverId })),
      new HostStore("buildbox", () => remoteEntry, new FakeLink(remoteTransport, { hostname: "buildbox", localServerId: localTransport.serverId })),
    ],
    sidebar: new SidebarPrefs(false),
    fixture: true,
  });
}
