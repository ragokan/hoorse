// The daemon-outdated callout's host resolution: the last
// session's host, else this Mac's daemon, else the first (local first) — one host, never all.
//   nsh test -j 1 src/features/sidebar/daemon-outdated-callout-source.test.ts
import { expect, test } from "nsh/test";
import { HostStore } from "../../core";
import { createFixtureCore, FakeLink, FakeTransport, buildRemoteFixture } from "../../core/fixtures";
import { resolveDaemonOutdatedHost } from "./daemon-outdated-callout-source";

function remoteStore(refusedDaemonVersion: string): HostStore {
  const link = new FakeLink(new FakeTransport(buildRemoteFixture(), { serverId: "srv_remote" }), {
    refusedDaemonVersion,
    localServerId: "srv_fixture",
  });
  return new HostStore("remote", () => ({ id: "remote", kind: "remote", label: "Lab", url: "ws://lab:3737/ws" }), link);
}

test("the last session's host wins, even over this Mac's daemon", () => {
  const core = createFixtureCore({ offlineHost: false, refusedDaemonVersion: "0.0.18" });
  const remote = remoteStore("0.0.18");
  const hosts = [core.host("local")!, remote];
  expect(resolveDaemonOutdatedHost(hosts, "remote")?.id).toBe("remote");
  remote.dispose();
  core.dispose();
});

test("unknown selection falls back to this Mac's daemon, then to the first host", () => {
  const core = createFixtureCore({ offlineHost: false, refusedDaemonVersion: "0.0.20" });
  const remote = remoteStore("0.0.18");
  // Remote first in the list: the local daemon still wins over order (orderHostsLocalFirst).
  const hosts = [remote, core.host("local")!];
  expect(resolveDaemonOutdatedHost(hosts, null)?.id).toBe("local");
  expect(resolveDaemonOutdatedHost(hosts, "gone")?.id).toBe("local");
  expect(resolveDaemonOutdatedHost([remote], null)?.id).toBe("remote");
  expect(resolveDaemonOutdatedHost([], null)).toBe(null);
  remote.dispose();
  core.dispose();
});
