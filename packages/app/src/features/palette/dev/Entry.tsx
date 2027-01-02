// Dev entry for package 7 (Command Center, History, shortcuts): the shell over the fixture Core
// with the palette, History, the shortcut help, the sidebar and add-project (the host chooser)
// registered. Tests that need every feature (Usage) open dev/FixtureApp.tsx instead.
//   nsh build src/features/palette/dev/Entry.tsx -o .nsh/palette-out
//   nsh test src/features/palette/dev/palette.test.tsx
// A failing file search for the error state: Storage "@hoorse:dev/palette-files" = "error".
// The session screens: Storage "@hoorse:dev/palette-session" = "session" registers them; "unsupported" also has
// the local host report an unsupported OpenCode version, and "stopped" stops its OpenCode service (in both the
// session reads but takes no writes).
// A pasted session ID: Storage "@hoorse:dev/palette-pasted" = "1" seeds a session with an OpenCode-shaped ID
// (PASTED_SESSION_ID) on studio, which the fixture's own `ses_fx_*` IDs are too short to be.
// Build box (the fixture's second host) stays offline: History's host filter retries offline hosts as it
// opens (`retryOnOpen`), and the fixture link would connect on a retry.
import { host, keymap, mount, signal, Storage } from "nsh";
import { HoorseApp, runAction } from "../../../app";
import { withExtFixtures } from "../../../core/ext/fixtures";
import { createFixtureCore, fixtureLink } from "../../../core/fixtures";
import { FakeCallError } from "../../../core/fixtures/fake-transport";
import { registerAddProjectFeature } from "../../add-project";
import { registerHistoryFeature } from "../../history";
import { registerNewSessionFeature } from "../../new-session";
import { registerSessionFeature } from "../../session";
import { registerShortcutsFeature } from "../../shortcuts";
import { registerSidebarFeature } from "../../sidebar/register";
import { registerPaletteFeature, setFolderFileSearcher } from "../index";
import { useCommandCenterActions } from "../state";
import { fixtureFileSearcher } from "./fixture-files";

export const FILES_SCENARIO_KEY = "@hoorse:dev/palette-files";
export const SESSION_SCENARIO_KEY = "@hoorse:dev/palette-session";
export const UNSUPPORTED_OPENCODE = "OpenCode 1.0.0 is not supported. Update OpenCode.";
export const PASTED_SCENARIO_KEY = "@hoorse:dev/palette-pasted";
export const PASTED_SESSION_ID = "ses_dc3a145dbffep3gixHZdhNevce";
/** Dev only: `command-center.files` has no default key, so the tests run it with this one. */
export const FILES_SCOPE_DEV_KEY = "mod+alt+p";
/**
 * Dev only, for the selection rules: each press gives a "Selection" source its next list (it still loads for the
 * first two), listed first in the palette. A row that runs stores its title under SELECTION_RAN_KEY.
 */
export const SELECTION_STAGE_DEV_KEY = "mod+alt+l";
export const SELECTION_RAN_KEY = "@hoorse:dev/palette-ran";
const SELECTION_STAGES = [
  { titles: ["Beta", "Gamma"], loading: true },
  { titles: ["Alpha", "Beta", "Gamma"], loading: true },
  { titles: ["Alpha", "Beta", "Gamma"], loading: false },
  { titles: ["Zero", "Alpha", "Beta", "Gamma"], loading: false },
];

let filesScenario: string | null = null;
void Storage.getItem(FILES_SCENARIO_KEY).then((value) => {
  filesScenario = value;
});
setFolderFileSearcher(async (input) => {
  if (filesScenario === "error") throw new Error("File search is not available on this host");
  return fixtureFileSearcher(input);
});
registerPaletteFeature();
registerShortcutsFeature();
registerHistoryFeature();
registerSidebarFeature();
registerAddProjectFeature();
keymap.bind(FILES_SCOPE_DEV_KEY, () => runAction("command-center.files", { source: "keyboard" }), { when: "always" });
const selection = signal<(typeof SELECTION_STAGES)[number] | null>(null);
let selectionStage = 0;
keymap.bind(
  SELECTION_STAGE_DEV_KEY,
  () => {
    const stage = SELECTION_STAGES[selectionStage++];
    if (stage) selection.set(stage);
  },
  { when: "always", overFocused: true },
);

function SelectionSource() {
  useCommandCenterActions({
    sourceId: "dev-selection",
    enabled: () => selection() !== null,
    loading: () => selection()?.loading === true,
    actions: () =>
      (selection()?.titles ?? []).map((title, rank) => ({
        id: title.toLowerCase(),
        group: "Selection",
        groupRank: -1000,
        rank,
        keywords: [],
        visibility: "always",
        presentation: { kind: "action", title },
        run: () => void Storage.setItem(SELECTION_RAN_KEY, title),
      })),
  });
  return null;
}

const core = createFixtureCore();
// The daemon's ext (the OpenCode service among it), as the app has: the session screen takes writes, and so offers
// its rewind, only while the service is ready and connected.
const ext = withExtFixtures(core);
fixtureLink(core, "buildbox").retry = () => {};
// `app.host.send("dev.history.refuse-unarchive", { sessionID, message })`: the local host refuses to unarchive that session
// with `message` (no message: it accepts again).
const refusedUnarchive = new Map<string, string>();
fixtureLink(core, "local").transport.addRpcHandler((method, input) => {
  const message = method === "sessions.unarchive" ? refusedUnarchive.get(input?.sessionID) : undefined;
  if (message) throw new FakeCallError(409, { message });
  return undefined;
});
// `app.host.send("dev.palette.fail-call", { call: "POST /api/…", message })`: the local host's calls to that route fail with
// `message` (no message: they answer again).
host.on("dev.palette.fail-call", (payload) => {
  const input = payload as { call: string; message?: string };
  const failures = fixtureLink(core, "local").transport.failures;
  if (input.message) failures.set(input.call, new Error(input.message));
  else failures.delete(input.call);
});
// `app.host.send("dev.palette.emit", { type, data })`: a live event of the local host.
host.on("dev.palette.emit", (payload) => {
  const { type, data } = payload as { type: string; data: Record<string, unknown> };
  fixtureLink(core, "local").transport.emit(type as never, data as never);
});
// `app.host.send("dev.history.change", { sessionID, change })`: another client starts ("run") or restores the
// session once its next delete inspection has been answered, so while that delete's confirmation is up.
host.on("dev.history.change", (payload) => {
  const input = payload as { sessionID: string; change: "run" | "restore" };
  const transport = fixtureLink(core, "local").transport;
  let walked = false;
  const remove = transport.addRoute((call) => {
    if (call.path === "/api/session" && call.query?.parentID === input.sessionID) walked = true;
    if (walked && call.path === "/api/session/active") {
      remove();
      setTimeout(() => {
        if (input.change === "run") transport.active.add(input.sessionID);
        else void core.host("local")?.unarchive(input.sessionID);
      }, 0);
    }
    return undefined;
  });
});
// `app.host.send("dev.history.nest", { sessionID, parentID })`: makes one archived session a child of another, before the
// archive is read.
host.on("dev.history.nest", (payload) => {
  const input = payload as { sessionID: string; parentID: string };
  const session = fixtureLink(core, "local").transport.archived.get(input.sessionID)!;
  session.parentID = input.parentID;
});
host.on("dev.history.refuse-unarchive", (payload) => {
  const input = payload as { sessionID: string; message?: string };
  if (input.message) refusedUnarchive.set(input.sessionID, input.message);
  else refusedUnarchive.delete(input.sessionID);
});
// The session screens (and their rewind, for the Rewind latest turn rows) only on request, read before mounting.
const read = (key: string) => Storage.getItem(key).catch(() => null);
void Promise.all([read(SESSION_SCENARIO_KEY), read(PASTED_SCENARIO_KEY)]).then(async ([scenario, pasted]) => {
  if (scenario === "launcher") registerNewSessionFeature(core);
  if (scenario === "session" || scenario === "unsupported" || scenario === "stopped") registerSessionFeature(core);
  if (scenario === "unsupported") fixtureLink(core, "local").transport.setVersionMismatch(UNSUPPORTED_OPENCODE);
  const transport = ext.get("local")?.transport;
  if (scenario === "stopped" && transport) transport.openCodeVersion = null;
  if (pasted === "1") {
    const local = core.host("local")!;
    const directory = local.session("ses_fx_idle")?.location.directory ?? "/";
    await local.api
      .createSession({ id: PASTED_SESSION_ID, location: { directory }, title: "Trace the pasted session" })
      .catch(() => undefined);
  }
  mount(() => (
    <HoorseApp core={core}>
      <SelectionSource />
    </HoorseApp>
  ));
});
