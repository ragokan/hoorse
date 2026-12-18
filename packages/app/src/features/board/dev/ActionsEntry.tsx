// Dev entry for the Board's item actions: the item menu (right-click row and "…" button) and the Status picker. Storage
// "@hoorse:dev/board-actions" holds JSON { variant, board?, options?, project? }: variant "menu" | "picker", options the plugin
// fixture's (dev/actions-fixture.ts, which the gates and refusals are tested with), project the picker's project over the default.
// With `board` the plugin answers from the whole Board's fake source (dev/fixture.ts, options: BoardFixtureOptions), the item is its
// Start session example #387 (the picker's #691, which sits in a project) and the frames are taken from it.
//   nsh build src/features/board/dev/ActionsEntry.tsx -o .nsh/board-actions-out
import { mount, signal, Storage, View } from "nsh";
import { Window } from "nsh/desktop";
import type { BoardItemProject } from "@hoorse/protocol/board";
import { route } from "../../../app";
import { CoreContext } from "../../../core";
import { createFixtureCore, fixtureTransport } from "../../../core/fixtures";
import type { BoardItem } from "@hoorse/protocol/board";
import { AppearanceProvider } from "../../../ui/appearance";
import { IconButton, ToastHost, UiText } from "../../../ui";
import { boardApi } from "../api";
import { ItemActionsMenu } from "../actions/menu";
import { bindStartCore } from "../actions/start";
import { StatusPicker } from "../actions/status-picker";
import { installActionsFixture, ISSUE, STATUS_PROJECT, type ActionsFixtureOptions } from "./actions-fixture";
import { BOARD_FIXTURE, installBoardFixture, type BoardFixtureOptions } from "./fixture";

export const BOARD_ACTIONS_DEV_KEY = "@hoorse:dev/board-actions";

interface Config {
  variant: "menu" | "picker";
  board?: boolean;
  options?: ActionsFixtureOptions & BoardFixtureOptions;
  project?: Partial<BoardItemProject>;
}

const core = createFixtureCore({ offlineHost: false });
const config = signal<Config>({ variant: "menu" });
const ready = signal(false);
/** The plugin requests so far, in order (a test's probe). */
const requests = signal<string[]>([]);
/** The item the menu and the picker are about, and the project its Status sits in. */
const shown = signal<{ item: BoardItem; project: BoardItemProject }>({ item: ISSUE, project: STATUS_PROJECT });

async function start() {
  const stored = await Storage.getItem(BOARD_ACTIONS_DEV_KEY).catch(() => null);
  if (stored) config.set({ ...config(), ...JSON.parse(stored) });
  const host = core.host("local")!;
  while (host.phase() !== "ready") await new Promise((resolve) => setTimeout(resolve, 20));
  const fake = fixtureTransport(core);
  fake.addRpcHandler((method) => {
    // After the call returns: a menu asks for the folders while it renders, and a signal written there warns.
    if (method.startsWith("board.")) queueMicrotask(() => requests.set([...requests(), method]));
    return undefined;
  });
  if (config().board) {
    installBoardFixture(fake, config().options);
    // #387 is the Start session example; #691 sits in the project, so the picker is about it.
    const read = (ref: string) => boardApi(host).item({ ref }).then((answer) => answer.item);
    const item = await read(config().variant === "picker" ? `${BOARD_FIXTURE.aurora}#691` : BOARD_FIXTURE.startRef);
    if (item) shown.set({ item, project: item.projects[0] ?? STATUS_PROJECT });
  } else installActionsFixture(fake, config().options);
  bindStartCore(core);
  ready.set(true);
}
void start();

function Page() {
  const project = (): BoardItemProject => ({ ...shown().project, ...config().project });
  return (
    <View class="flex-1 gap-3 bg-surface0 px-4 pb-4 pt-12" testID="board-actions-page">
      <If when={!config().board}>
        <UiText size="sm" color="foreground-muted" testID="probe-route">
          {`route:${route().kind}`}
        </UiText>
        <UiText size="sm" color="foreground-muted" testID="probe-requests">
          {`requests:${requests().join(",")}`}
        </UiText>
      </If>
      <If when={ready()}>
        <If when={config().variant === "menu"}>
          <View class="w-full max-w-[520px] gap-3">
            <ItemActionsMenu hostId="local" item={shown().item} mode="context">
              <View class="min-h-11 flex-row items-center gap-3 rounded-(--radius-control) border border-border px-3" testID="board-row">
                <UiText size="base" weight="book" numberOfLines={1} class="shrink">
                  {`#${shown().item.number} ${shown().item.title}`}
                </UiText>
              </View>
            </ItemActionsMenu>
            <View class="flex-row">
              <ItemActionsMenu hostId="local" item={shown().item} mode="press">
                <IconButton icon="dots" accessibilityLabel="More" testID="board-more" />
              </ItemActionsMenu>
            </View>
          </View>
        </If>
        <If when={config().variant === "picker"}>
          <View class="w-full max-w-[320px]">
            <StatusPicker hostId="local" itemRef={shown().item.ref} project={project()} />
          </View>
        </If>
      </If>
      <ToastHost />
    </View>
  );
}

mount(() => (
  <Window id="main" title="Board actions dev" defaultSize={{ width: 1200, height: 720 }} titleBar={{ style: "hidden", controlsOffset: { x: 16, y: 14 } }}>
    <CoreContext.Provider value={core}>
      <AppearanceProvider>
        <Page />
      </AppearanceProvider>
    </CoreContext.Provider>
  </Window>
));
