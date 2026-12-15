// A Core whose local daemon is current and whose remote host ("Lab", id "remote") is outdated, for the
// daemon-outdated callout's last-session tests: the remembered remote session is live ("live"), archived
// with a live parent ("archived-child"), or archived with none ("archived-root");
// "child-live" is a live child of the second remote session (archived while mounted in the root test).
import { coreFromStores, HostStore, SidebarPrefs, type Core } from "../../../core";
import { buildFixture, buildRemoteFixture, FakeLink, FakeTransport } from "../../../core/fixtures";

export type OutdatedRemoteVariant = "live" | "archived-child" | "archived-root" | "child-live";

export function outdatedRemoteCore(variant: OutdatedRemoteVariant): Core {
  const now = Date.now();
  const localEntry = { id: "local", kind: "local" as const, label: "studio", url: "ws://127.0.0.1:3737/ws" };
  const local = new HostStore(
    "local",
    () => localEntry,
    new FakeLink(new FakeTransport(buildFixture(now), { serverId: "srv_local" }), {
      version: "0.1.0",
      localServerId: "srv_local",
    }),
  );
  const data = buildRemoteFixture(now);
  const [first, second] = data.sessions;
  if (variant === "child-live" && first && second) {
    // Both live, the first a child of the second: the root reconcile test archives the child while
    // the sidebar is gone and expects the selection to move to this live parent.
    data.sessions = [{ ...first, parentID: second.id }, second];
  }
  if (variant !== "live" && variant !== "child-live" && first && second) {
    data.sessions = [second];
    data.archived = [
      {
        ...first,
        ...(variant === "archived-child" ? { parentID: second.id } : {}),
        time: { ...first.time, archived: now - 1000 },
      },
    ];
  }
  const remoteEntry = { id: "remote", kind: "remote" as const, label: "Lab", url: "ws://lab:3737/ws" };
  const remote = new HostStore(
    "remote",
    () => remoteEntry,
    new FakeLink(new FakeTransport(data, { serverId: "srv_remote" }), {
      version: "0.0.18",
      localServerId: "srv_local",
    }),
  );
  return coreFromStores({ stores: [local, remote], sidebar: new SidebarPrefs(false), fixture: true });
}
