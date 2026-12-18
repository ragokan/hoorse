// Dev entry for the Board Sources sheet: the sheet over the fake Board source (made-up orgs only), open on start.
//   nsh test src/features/board/dev/sources.test.tsx
// Storage "@hoorse:dev/board-sources" JSON options: { sources?, sourcesWithoutRepos?, owners?, outdated?, scope?, gh?, twoHosts?, refreshing?, stale?, open? }.
// Storage "@hoorse:dev/board-sources-calls": every board.* RPC the app sent, JSON [{ host, method, input }].
import { mount, signal, Storage, View } from "nsh";
import { Window } from "nsh/desktop";
import type { BoardProjectResponse, BoardSources, BoardSourcesResponse, GhStatus } from "@hoorse/protocol/board";
import { DEFAULT_BOARD_SOURCES } from "@hoorse/protocol/board";
import { CoreContext } from "../../../../core";
import { FakeCallError, createFixtureCore, fixtureLink, fixtureTransport, type FakeTransport } from "../../../../core/fixtures";
import { AppearanceProvider } from "../../../../ui/appearance";
import { Button } from "../../../../ui";
import { BOARD_FIXTURE, BOARD_LOGIN, installBoardFixture } from "../../dev/fixture";
import { SourcesSheet } from "../sheet";

export const CONFIG_KEY = "@hoorse:dev/board-sources";
export const CALLS_KEY = "@hoorse:dev/board-sources-calls";

interface DevConfig {
  sources?: Partial<Pick<BoardSources, "project" | "mine" | "repos">>;
  /** The host answers sources as an older plugin: no `repos` key. */
  sourcesWithoutRepos?: boolean;
  /** The owners the host limits the Board to. */
  owners?: string[];
  outdated?: boolean;
  scope?: "ok" | "missing";
  gh?: GhStatus;
  twoHosts?: boolean;
  /** With twoHosts: the second host keeps the Board fresh in the background (`refresh: true`). */
  refreshing?: boolean;
  stale?: boolean;
  open?: boolean;
}

const SECOND_PROJECT = "acme/projects/7";
const SECOND_TITLE = "Acme roadmap";

function secondProjectAnswer(): BoardProjectResponse {
  return {
    gh: "ok",
    login: BOARD_LOGIN,
    fetched: Date.now(),
    stale: false,
    scope: "ok",
    project: {
      id: "PVT_fx_acme",
      owner: "acme",
      number: 7,
      title: SECOND_TITLE,
      url: "https://github.com/orgs/acme/projects/7",
      statusField: "PVTSSF_fx_acme",
      canWrite: true,
    },
    columns: [
      { option: "opt_todo", name: "Todo", color: "GRAY", count: 2, mine: 1 },
      { option: "opt_done", name: "Done", color: "GREEN", count: 40, mine: 2 },
    ],
    items: [],
    total: 42,
    truncated: false,
  };
}

function installDevHandlers(fake: FakeTransport, hostId: string, calls: { host: string; method: string; input: unknown }[]) {
  fake.addRpcHandler((method, input) => {
    if (!method.startsWith("board.")) return undefined;
    calls.push({ host: hostId, method, input: input ?? null });
    void Storage.setItem(CALLS_KEY, JSON.stringify(calls));
    return undefined;
  });
  fake.addRpcHandler((method, input) => {
    if (method === "board.project" && input?.project === SECOND_PROJECT) return { output: secondProjectAnswer() };
    return undefined;
  });
}

function installStaleSources(fake: FakeTransport) {
  let stored: BoardSources = { ...DEFAULT_BOARD_SOURCES };
  let rev = 0;
  let refusedOnce = false;
  const answer = (): BoardSourcesResponse => ({ ...stored, rev, suggested: stored.project ? null : BOARD_FIXTURE.project });
  fake.addRpcHandler((method, input) => {
    if (method === "board.sources.get") return { output: answer() };
    if (method === "board.sources.set") {
      if (!refusedOnce) {
        refusedOnce = true;
        rev += 1; // another device saved in between
        throw new FakeCallError(
          400,
          { _tag: "RpcError", type: "board.policy", message: "The sources changed on another device", data: { code: "stale_rev" } },
          "The sources changed on another device",
        );
      }
      if (input?.rev !== rev)
        throw new FakeCallError(
          400,
          { _tag: "RpcError", type: "board.policy", message: "The sources changed on another device", data: { code: "stale_rev" } },
          "The sources changed on another device",
        );
      stored = { v: 1, rev: rev + 1, project: input.sources.project ?? null, mine: { ...input.sources.mine } };
      rev += 1;
      return { output: answer() };
    }
    return undefined;
  });
}

function Page(props: { initiallyOpen: boolean }) {
  const open = signal(props.initiallyOpen);
  return (
    <View class="flex-1 bg-surface0">
      <View class="flex-1 items-center justify-center">
        <Button variant="outline" onPress={() => open.set(true)} testID="sources-open">
          Board sources
        </Button>
      </View>
      <SourcesSheet open={open()} onClose={() => open.set(false)} />
    </View>
  );
}

void Storage.getItem(CONFIG_KEY)
  .catch(() => null)
  .then(async (raw) => {
    let config: DevConfig = {};
    try {
      if (raw) config = JSON.parse(raw) as DevConfig;
    } catch {
      // keep defaults
    }
    const core = createFixtureCore({ offlineHost: true });
    const calls: { host: string; method: string; input: unknown }[] = [];
    const local = fixtureTransport(core, "local");
    installDevHandlers(local, "local", calls);
    if (config.stale) installStaleSources(local);
    installBoardFixture(local, {
      outdated: config.outdated,
      scope: config.scope,
      gh: config.gh,
      sources: config.sources,
      owners: config.owners,
      sourcesWithoutRepos: config.sourcesWithoutRepos,
    });
    if (config.twoHosts) {
      const remote = fixtureTransport(core, "buildbox");
      installDevHandlers(remote, "buildbox", calls);
      installBoardFixture(remote, {
        sources: { project: SECOND_PROJECT, mine: { assigned: false, authored: false, reviews: true } },
        refresh: config.refreshing,
      });
    }
    const localHost = core.host("local")!;
    while (localHost.phase() !== "ready") await new Promise((resolve) => setTimeout(resolve, 10));
    if (config.twoHosts) {
      // createFixtureCore drops its second host offline after its first sync; bring it back online.
      const link = fixtureLink(core, "buildbox");
      for (let i = 0; i < 200 && link.status() !== "offline"; i++) await new Promise((resolve) => setTimeout(resolve, 10));
      link.setStatus("online");
      const remoteHost = core.host("buildbox")!;
      while (!remoteHost.connected() || remoteHost.phase() !== "ready") await new Promise((resolve) => setTimeout(resolve, 10));
    }
    mount(() => (
      <Window id="main" title="Board sources" defaultSize={{ width: 1280, height: 800 }} titleBar={{ style: "hidden", controlsOffset: { x: 16, y: 14 } }}>
        <CoreContext.Provider value={core}>
          <AppearanceProvider>
            <Page initiallyOpen={config.open !== false} />
          </AppearanceProvider>
        </CoreContext.Provider>
      </Window>
    ));
  });