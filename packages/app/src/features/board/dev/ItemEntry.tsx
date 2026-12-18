// Dev entry for the Board's item page: the page (or the phone sheet) over the fixture host and the fake Board source (dev/fixture.ts).
// Storage "@hoorse:dev/board-item" holds JSON { ref, presentation, outdated?, gh?, fail?, second?, debug? }: ref is an item of the fake source
// (default northwind/aurora#691, issue) or one of EXTRA_REFS, presentation "page" (default) or "sheet", outdated an older plugin, gh
// "missing" | "signed-out", fail a host that fails its reads, second a second session linking #702. The route the page navigates to shows in "board-dev-route"
// the closes in "board-dev-closed" and the item reads in "board-dev-reads".
//   nsh build src/features/board/dev/ItemEntry.tsx -o .nsh/board-item-out
import { mount, signal, Storage, View } from "nsh";
import { Window } from "nsh/desktop";
import { route, routePath } from "../../../app";
import { CoreContext } from "../../../core";
import { createFixtureCore, fixtureTransport } from "../../../core/fixtures";
import { UiText } from "../../../ui";
import { AppearanceProvider } from "../../../ui/appearance";
import { BoardItemPage } from "../item/page";
import { BOARD_FIXTURE, installBoardFixture, type BoardFixtureOptions } from "./fixture";
import { installItemExtras, type ItemExtrasOptions } from "./item-extras";

export const BOARD_ITEM_KEY = "@hoorse:dev/board-item";

interface Config extends BoardFixtureOptions, ItemExtrasOptions {
  ref: string;
  presentation: "page" | "sheet";
  /** False draws no debug lines (a screenshot). */
  debug?: boolean;
}

const core = createFixtureCore({ offlineHost: false });
const ready = signal(false);
const config = signal<Config>({ ref: `${BOARD_FIXTURE.aurora}#691`, presentation: "page" });
const closed = signal(0);
const reads = signal(0);

async function start() {
  const stored = await Storage.getItem(BOARD_ITEM_KEY).catch(() => null);
  if (stored) config.set({ ...config(), ...JSON.parse(stored) });
  const host = core.host("local")!;
  while (host.phase() !== "ready") await new Promise((resolve) => setTimeout(resolve, 20));
  const fake = fixtureTransport(core);
  // Counts the item reads; answers nothing.
  fake.addRpcHandler((method) => {
    if (method === "board.item") reads.set(reads() + 1);
    return undefined;
  });
  // The extras answer first; the fake source seeds its session before the host syncs.
  installItemExtras(fake, config());
  installBoardFixture(fake, config());
  await host.sync();
  ready.set(true);
}
void start();

function Page() {
  return (
    <View class="flex-1 bg-surface0" testID="board-dev-page">
      <If when={ready()}>
        <View class="flex-1">
          <BoardItemPage hostId="local" itemRef={config().ref} presentation={config().presentation} onClose={() => closed.set(closed() + 1)} />
        </View>
      </If>
      <If when={config().debug !== false}>
      <View class="absolute bottom-0 left-0">
        <UiText testID="board-dev-route">{routePath(route())}</UiText>
        <UiText testID="board-dev-closed">{`closed ${closed()}`}</UiText>
        <UiText testID="board-dev-reads">{`reads ${reads()}`}</UiText>
      </View>
      </If>
    </View>
  );
}

mount(() => (
  <Window id="main" title="Board item dev" defaultSize={{ width: 1440, height: 860 }} titleBar={{ style: "hidden", controlsOffset: { x: 16, y: 14 } }}>
    <CoreContext.Provider value={core}>
      <AppearanceProvider>
        <Page />
      </AppearanceProvider>
    </CoreContext.Provider>
  </Window>
));
