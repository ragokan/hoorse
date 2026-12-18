// Dev entry for the Work card: the card over the fixture host in one placement, as a screenshot or test opens it.
// Storage "@hoorse:dev/work-card" holds JSON { session, variant, sidebar? }: session "card" is the mockup's data (two needs, four links,
// a checkout and 6 more, gh ok), "card-3" adds a pending permission (three needs), "card-sub" its subagent's pending permission and human question (four needs; the subagent's parent-routed question and stored need are not listed), "gh-footer" has gh signed out, "tree" and "tree-pr" are a
// work tree without and with a pull request, "no-gh" a session whose gh is missing, "watch" links with watches (the Watching row: a pull
// request with checks, review and merge, an issue with comment and close, an unwatched pull request), "watch-long" the same with all five events
// on the pull request, "tree-worktrees" a work tree with its other worktrees listed, "farm" a folder with one repository of 46 linked worktrees listed under it and "farm-before" the same folder as an older
// plugin answered (every worktree its own checkout), "nested" a work tree that holds a detached clone with a linked worktree and a clone with a pull request, "nested-before" the same session before the card listed them, "many" a card taller than the window (6 needs, 8 links, 50 checkouts), "long" a need title and a linked PR title wider than a phone with a long multi-line message, a one-line need, a subagent's need and a permission with a message, "clip" long one-line text that truncates in the card (the hover tooltips), "status" links with a project Status, a pull request's review and failing checks; variant "column" | "popover" | "tab" | "sheet";
// "automations" is the card session with two scheduled things (an active "every 5 minutes" and a paused cron), "automations-all" the card
// session with every kind the card lists (and the ones it leaves out) and "timer" a session with a wake-up and nothing else;
// sidebar draws a 280 pt sidebar at the left (the 1200 pt window with the sidebar open).
//   nsh build src/features/work/dev/Entry.tsx -o .nsh/work-out
import { mount, signal, Storage, View } from "nsh";
import { Window } from "nsh/desktop";
import { route, routePath } from "../../../app";
import { CoreContext } from "../../../core";
import { extFixture, withExtFixtures } from "../../../core/ext/fixtures";
import { createFixtureCore, fixtureTransport, seedWorkFixture, WORK_IDS, workAutomations, workTreeWithPr, workTreeWithWorktrees } from "../../../core/fixtures";
import { UiText } from "../../../ui";
import { AppearanceProvider } from "../../../ui/appearance";
import { WorkCard, type WorkVariant } from "../card";
import { useWorkSummary } from "../index";
import { workModel } from "../store";

export const WORK_DEV_KEY = "@hoorse:dev/work-card";

const core = createFixtureCore({ offlineHost: false });
withExtFixtures(core);
const ready = signal(false);
const config = signal<{ session: string; variant: WorkVariant; sidebar?: boolean; width?: number }>({ session: "card", variant: "column" });

const SESSIONS: Record<string, string> = {
  card: WORK_IDS.card,
  "card-3": WORK_IDS.card,
  "card-sub": WORK_IDS.card,
  "gh-footer": WORK_IDS.card,
  tree: WORK_IDS.tree,
  "tree-pr": WORK_IDS.tree,
  "no-gh": WORK_IDS.noGh,
  watch: WORK_IDS.watched,
  "watch-long": WORK_IDS.watched,
  "tree-worktrees": WORK_IDS.tree,
  farm: WORK_IDS.farm,
  "farm-before": WORK_IDS.farm,
  nested: WORK_IDS.nested,
  "nested-before": WORK_IDS.nested,
  many: WORK_IDS.many,
  long: WORK_IDS.long,
  clip: WORK_IDS.clip,
  status: WORK_IDS.status,
  automations: WORK_IDS.card,
  "automations-all": WORK_IDS.card,
  timer: WORK_IDS.timer,
};

async function start() {
  const stored = await Storage.getItem(WORK_DEV_KEY).catch(() => null);
  if (stored) config.set({ ...config(), ...JSON.parse(stored) });
  const host = core.host("local")!;
  while (host.phase() !== "ready") await new Promise((resolve) => setTimeout(resolve, 20));
  const fake = fixtureTransport(core);
  const session = config().session;
  seedWorkFixture(fake, Date.now(), {
    permission: session === "card-3" || session === "tree" || session === "tree-pr" || session === "tree-worktrees" || session === "no-gh",
    subagent: session === "card-sub",
    gh: session === "gh-footer" ? "signed-out" : "ok",
    watched: session === "watch" || session === "watch-long",
    longWatch: session === "watch-long",
    farm: session === "farm" ? "after" : session === "farm-before" ? "before" : undefined,
    nested: session === "nested" ? "after" : session === "nested-before" ? "before" : undefined,
    many: session === "many",
    long: session === "long",
    clip: session === "clip",
    status: session === "status",
    timer: session === "timer",
  });
  if (session === "automations") extFixture(core).automations = workAutomations(Date.now(), "pair");
  if (session === "automations-all") extFixture(core).automations = workAutomations(Date.now(), "all");
  if (session === "timer") extFixture(core).automations = workAutomations(Date.now(), "timer");
  if (config().session === "tree-pr") fake.workStates.set(WORK_IDS.tree, workTreeWithPr());
  if (config().session === "tree-worktrees") fake.workStates.set(WORK_IDS.tree, workTreeWithWorktrees());
  await host.sync();
  // A session without a record learns it has a repository from its first work.state read.
  await workModel(host, SESSIONS[config().session] ?? WORK_IDS.card).refresh();
  ready.set(true);
}
void start();

/** What the session screen holds beside the card: the Work summary, which keeps the session's scheduled things read. */
function Summary(props: { sessionId: string }) {
  useWorkSummary("local", props.sessionId);
  return null;
}

function Page() {
  const sessionId = () => SESSIONS[config().session] ?? WORK_IDS.card;
  const tab = () => config().variant === "tab";
  const sheet = () => config().variant === "sheet";
  return (
    <View class="flex-1 flex-row bg-surface0" testID="work-dev-page">
      <If when={config().sidebar}>
        <View class="h-full w-[280px] bg-surface-sidebar" testID="work-dev-sidebar" />
      </If>
      <View class="flex-1">
      <If when={ready()}>
        <Summary sessionId={sessionId()} />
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
          <View class="absolute right-[16px] top-[12px]" style={{ width: config().width ?? 240 }} testID="work-dev-slot">
            <WorkCard hostId="local" sessionId={sessionId()} variant={config().variant} />
          </View>
        </If>
      </If>
      </View>
      {/* The route a link or a row opened, once the card has navigated (the test reads it). */}
      <If when={route().kind === "board" || route().kind === "host-automations"}>
        <UiText class="absolute bottom-[4px] left-[4px]" testID="work-dev-route">
          {routePath(route())}
        </UiText>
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
