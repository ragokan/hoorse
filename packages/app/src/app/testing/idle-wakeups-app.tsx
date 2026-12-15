// Idle-wakeup measurement fixture: the real shell (HoorseApp) and features over the fixture Core
// with one fake host connected, timers counted by idle-instrument.ts. Route, visibility and clock
// are driven by src/app/idle-wakeups.test.tsx.
import "./idle-instrument"; // must stay first: wraps setTimeout/setInterval before other modules load
import { effect, host, mount, signal, Text, View } from "nsh";
import { watchAppState } from "../../core";
import { createFixtureCore, fixtureIds, fixtureTransport } from "../../core/fixtures";
import { loadLocalDaemonNativeModule } from "../../core/native";
import { registerFeatures } from "../../features";
import { getLocalDaemon } from "../../features/system";
import { Button } from "../../ui";
import { HoorseApp } from "../root";
import { bump, idleSnapshot, resetIdleCounters } from "./idle-instrument";

const START = 1_800_000_000_000;
const localDaemon = await loadLocalDaemonNativeModule();
const core = createFixtureCore({ offlineHost: false, now: START });

// A running background shell on the chat session, as composer/dev/Entry seeds one: the background
// work pill appears, and opening its panel mounts the Elapsed timer (tracks/background.tsx).
const fake = fixtureTransport(core);
const shellID = fake.startBackgroundShell(fixtureIds.longTimeline, "bun run dev");
fake.shells.set(shellID, {
  status: "running",
  command: "bun run dev",
  time: { started: START - 95_000 },
  file: `/tmp/opencode/shell/${shellID}.log`,
  output: "[dev] request 1 served in 12 ms",
});

// The fixture host's host calls and presence heartbeats are the transport activity the fixture has.
const rawCall = fake.call.bind(fake);
fake.call = ((input: Parameters<typeof fake.call>[0], options?: Parameters<typeof fake.call>[1]) => {
  bump("transport.calls");
  bump(`transport.call ${input.method} ${input.path}`);
  return rawCall(input, options);
}) as typeof fake.call;
const rawHeartbeat = fake.sendHeartbeat.bind(fake);
fake.sendHeartbeat = (payload: Parameters<typeof fake.sendHeartbeat>[0]) => {
  bump("transport.heartbeats");
  rawHeartbeat(payload);
};

// A folder's repository changes branch; by default the daemon announces it with vcs.branch.updated.
// `event: false` changes it without telling anyone (branch-reader.test's hidden/return checks).
host.on("dev.idle.branch", (payload) => {
  const input = payload as { directory: string; branch: string; event?: boolean };
  fake.git.repo(input.directory).branch.current = input.branch;
  if (input.event !== false) fake.emit("vcs.branch.updated", {}, { location: { directory: input.directory } });
});

registerFeatures(core, { localDaemon });
// ownedCheck (local-daemon-native.ts) is scheduled once getLocalDaemon()'s promise resolves.
const localDaemonState = signal("starting");
void getLocalDaemon()
  .then(() => localDaemonState.set("ready"))
  .catch(() => localDaemonState.set("failed"));

function Probe() {
  const report = signal("");
  let seq = 0;
  watchAppState(core);
  // Re-evaluated whenever a host store signal publishes: one bump per observed publication.
  effect(() => {
    core.hosts();
    const host = core.host("local");
    if (host) {
      host.link.status();
      host.phase();
      host.sessions();
      host.projects();
      host.archivedSessions();
      host.connected();
      host.availability();
      host.edges();
      host.foldersLoading();
      bump("store.hostPublications");
    }
  });
  return (
    <View class="absolute bottom-2 left-2 gap-1 bg-surface1 p-2" testID="idle-probe">
      <Button
        testID="idle-mark"
        onPress={() => {
          resetIdleCounters();
          seq = 0;
          report.set("");
        }}
      >
        Mark
      </Button>
      <Button
        testID="idle-report"
        onPress={() => {
          seq += 1;
          report.set(`IDLE_REPORT ${JSON.stringify({ seq, ...idleSnapshot() })}`);
        }}
      >
        Report
      </Button>
      <Text testID="idle-report-text">{report()}</Text>
      <Text testID="idle-local-daemon">{() => `local-daemon ${localDaemonState()}`}</Text>
    </View>
  );
}

mount(() => (
  <HoorseApp core={core}>
    <Probe />
  </HoorseApp>
));
