// Dev entry for the Work card: the card over the fixture host in one placement, as a screenshot or test opens it.
// Storage "@hoorse:dev/work-card" holds JSON { session: "card" | "tree" | "tree-pr" | "no-gh", variant: "column" | "popover" | "tab" | "sheet" }.
//   nsh build src/features/work/dev/Entry.tsx -o .nsh/work-out
import { mount, signal, Storage, View } from "nsh";
import { Window } from "nsh/desktop";
import { CoreContext } from "../../../core";
import { createFixtureCore, fixtureTransport, seedWorkFixture, WORK_IDS, workTreeWithPr } from "../../../core/fixtures";
import { AppearanceProvider } from "../../../ui/appearance";
import { WorkCard, type WorkVariant } from "../card";
import { workModel } from "../store";

export const WORK_DEV_KEY = "@hoorse:dev/work-card";

const core = createFixtureCore({ offlineHost: false });
const ready = signal(false);
const config = signal<{ session: string; variant: WorkVariant }>({ session: "card", variant: "column" });

const SESSIONS: Record<string, string> = {
  card: WORK_IDS.card,
  tree: WORK_IDS.tree,
  "tree-pr": WORK_IDS.tree,
  "no-gh": WORK_IDS.noGh,
};

async function start() {
  const stored = await Storage.getItem(WORK_DEV_KEY).catch(() => null);
  if (stored) config.set({ ...config(), ...JSON.parse(stored) });
  const host = core.host("local")!;
  while (host.phase() !== "ready") await new Promise((resolve) => setTimeout(resolve, 20));
  const fake = fixtureTransport(core);
  seedWorkFixture(fake);
  if (config().session === "tree-pr") fake.workStates.set(WORK_IDS.tree, workTreeWithPr());
  await host.sync();
  // A session without a record learns it has a repository from its first work.state read.
  await workModel(host, SESSIONS[config().session] ?? WORK_IDS.card).refresh();
  ready.set(true);
}
void start();

function Page() {
  const sessionId = () => SESSIONS[config().session] ?? WORK_IDS.card;
  const tab = () => config().variant === "tab";
  const sheet = () => config().variant === "sheet";
  return (
    <View class="flex-1 bg-surface0" testID="work-dev-page">
      <If when={ready()}>
        <If when={tab()}>
          <View class="h-full w-[380px] self-end bg-surface-sidebar" testID="work-dev-panel">
            <WorkCard hostId="local" sessionId={sessionId()} variant="tab" />
          </View>
        </If>
        <If when={sheet()}>
          <View class="flex-1 bg-surface-sidebar" testID="work-dev-sheet">
            <WorkCard hostId="local" sessionId={sessionId()} variant="sheet" />
          </View>
        </If>
        <If when={!tab() && !sheet()}>
          <View class="absolute right-[16px] top-[12px]" testID="work-dev-slot">
            <WorkCard hostId="local" sessionId={sessionId()} variant={config().variant} />
          </View>
        </If>
      </If>
    </View>
  );
}

mount(() => (
  <Window id="main" title="Work card dev" defaultSize={{ width: 1280, height: 720 }} titleBar={{ style: "hidden", controlsOffset: { x: 16, y: 14 } }}>
    <CoreContext.Provider value={core}>
      <AppearanceProvider>
        <Page />
      </AppearanceProvider>
    </CoreContext.Provider>
  </Window>
));
