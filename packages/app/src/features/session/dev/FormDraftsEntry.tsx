// Dev entry for the question-draft host-removal journey (session.question-draft.test.tsx): the shell
// over a two-host fixture Core whose host list this entry owns, so a test can start with no hosts,
// fill both in, draft on each, remove one host (the Core's hosts list loses it, as createCore's
// reconcile sets it when a host is removed) and restore it. The panel, files, new-session, sidebar
// and session features are registered as the app does. A host event drives the list:
// app.host.send("dev.form-drafts-hosts", { action: "remove" | "restore", id }) in a test.
// Storage "@hoorse:dev/session-route" names the first session, "<hostId>/<sessionId>".
//   nsh test -j 1 src/features/session/dev/session.question-draft.test.tsx
import { host, mount, signal, Storage, View } from "nsh";
import { navigate, HoorseApp, type Route } from "../../../app";
import { HostRegistry, HostStore, SidebarPrefs, type Core, type FormInfo } from "../../../core";
import { buildFixture, buildRemoteFixture, FakeLink, FakeTransport, fixtureIds } from "../../../core/fixtures";
import { withExtFixtures } from "../../../core/ext/fixtures";
import { registerFilesFeature } from "../../files";
import { registerNewSessionFeature } from "../../new-session";
import { registerPanelFeature } from "../../panel";
import { registerSidebarFeature } from "../../sidebar";
import { registerSessionFeature } from "..";
import { formDrafts } from "../../timeline/cards/form-drafts";

export const ROUTE_KEY = "@hoorse:dev/session-route";

/** The buildbox host's pending question (its draft is the other host's survivor in the journey). */
const REMOTE_FORM: FormInfo = {
  id: "frm_fx_remote_q",
  sessionID: fixtureIds.remoteA,
  title: "Remote question",
  metadata: { kind: "question" },
  fields: [
    {
      key: "q0",
      type: "string",
      title: "Pick a letter",
      custom: true,
      options: [
        { value: "alpha", label: "Alpha" },
        { value: "beta", label: "Beta" },
      ],
    },
    { key: "q1", type: "string", title: "Notes" },
  ],
};

function parseRoute(raw: string | null): Route {
  const [hostId, sessionId] = raw?.includes("/") ? raw.split("/") : ["local", fixtureIds.needsAnswer];
  return { kind: "session", hostId: hostId!, sessionId: sessionId! };
}

void Storage.getItem(ROUTE_KEY).catch(() => null).then((route) => {
  const localData = buildFixture();
  const remoteData = buildRemoteFixture();
  remoteData.forms = [...remoteData.forms, REMOTE_FORM];
  const localEntry = { id: "local", kind: "local" as const, label: "studio", url: "ws://127.0.0.1:3737/ws" };
  const remoteEntry = { id: "buildbox", kind: "remote" as const, label: "Build box", url: "ws://buildbox.local:3737/ws" };
  const localTransport = new FakeTransport(localData);
  const localStore = new HostStore("local", () => localEntry, new FakeLink(localTransport, { localServerId: localTransport.serverId }));
  const remoteStore = new HostStore("buildbox", () => remoteEntry, new FakeLink(new FakeTransport(remoteData, { serverId: "srv_fixture_remote" })));
  const stores = new Map([
    ["local", localStore],
    ["buildbox", remoteStore],
  ]);
  // The entry owns the host list, empty first: the shell mounts with no hosts, then both fill in.
  // Removal only loses the host from the list (what the draft watcher reads); the store is kept, so
  // restoring the host reopens its chats, as a re-added host's would.
  const hostsSignal = signal<HostStore[]>([]);
  const present = new Set<string>();
  const applyHosts = () => hostsSignal.set([...stores.keys()].filter((id) => present.has(id)).map((id) => stores.get(id)!));
  host.on("dev.form-drafts-hosts", (payload) => {
    const input = payload as { action?: string; id?: string };
    if (!input.id || !stores.has(input.id)) return;
    if (input.action === "remove") present.delete(input.id);
    else if (input.action === "restore") present.add(input.id);
    else return;
    applyHosts();
  });
  const core: Core = {
    registry: new HostRegistry({ includeLocal: false, persist: false }),
    hosts: () => hostsSignal(),
    host: (id) => hostsSignal().find((store) => store.id === id),
    sidebar: new SidebarPrefs(false),
    fixture: true,
    setAppState() {},
    dispose() {
      for (const store of stores.values()) {
        store.dispose();
        void store.link.close();
      }
      hostsSignal.set([]);
    },
  };
  registerPanelFeature();
  registerFilesFeature();
  registerSidebarFeature();
  registerNewSessionFeature(core);
  registerSessionFeature(core);
  const ready = signal(false);
  mount(() => (
    <HoorseApp core={core}>
      <If when={!ready()}>
        <View />
      </If>
    </HoorseApp>
  ));
  ready.set(true);
  // A draft seeded while the host list is still empty: filling the list in must clear nothing.
  const localForm = localData.forms.find((form) => form.id === "frm_fx_cache")!;
  formDrafts.slot("local", localForm).write({ values: { q0: "redis" }, texts: { q0: "seeded draft" }, page: 0 });
  present.add("local");
  present.add("buildbox");
  applyHosts();
  withExtFixtures(core);
  navigate(parseRoute(route), { replace: true });
});
