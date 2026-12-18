// Dev entry for the Board: the whole app over the fixture Core with the fake Board source (dev/fixture.ts) installed
// before the first host sync, so its linked session is listed. Storage "@hoorse:dev/board" holds JSON
// BoardFixtureOptions (`outdated`, `gh`, `scope`, `denyWrites`, `sources`). Each `board.mine` call adds one to Storage
// "@hoorse:dev/board-mine-reads", and each `board.project` call one to "@hoorse:dev/board-project-reads", for the polling tests.
// "@hoorse:dev/board-history" holds the router's history as JSON, for the flow tests.
//   nsh test src/features/board/dev/board.test.tsx
import { effect, mount, Storage } from "nsh";
import { history } from "../../../app/navigation/router";
import { HoorseApp } from "../../../app";
import { withExtFixtures } from "../../../core/ext/fixtures";
import { createFixtureCore, fixtureTransport } from "../../../core/fixtures";
import { registerFeatures } from "../..";
import { installBoardFixture, type BoardFixtureOptions } from "./fixture";

export const BOARD_DEV_KEY = "@hoorse:dev/board";
export const BOARD_MINE_READS_KEY = "@hoorse:dev/board-mine-reads";
export const BOARD_PROJECT_READS_KEY = "@hoorse:dev/board-project-reads";
export const BOARD_ITEMS_READS_KEY = "@hoorse:dev/board-items-reads";

const core = createFixtureCore();
withExtFixtures(core);
registerFeatures(core);

async function start() {
  const stored = await Storage.getItem(BOARD_DEV_KEY).catch(() => null);
  const options = (stored ? JSON.parse(stored) : {}) as BoardFixtureOptions;
  const transport = fixtureTransport(core);
  let reads = 0;
  let projectReads = 0;
  let itemsReads = 0;
  // Counts the reads ahead of the fixture's answer, and lets the call through to it.
  transport.addRpcHandler((method) => {
    if (method === "board.mine") void Storage.setItem(BOARD_MINE_READS_KEY, String(++reads));
    if (method === "board.project") void Storage.setItem(BOARD_PROJECT_READS_KEY, String(++projectReads));
    if (method === "board.items") void Storage.setItem(BOARD_ITEMS_READS_KEY, String(++itemsReads));
    return undefined;
  });
  installBoardFixture(transport, options);
  mount(() => {
    effect(() => void Storage.setItem("@hoorse:dev/board-history", JSON.stringify(history())));
    return <HoorseApp core={core} />;
  });
  // The fixture's linked session joins the catalog on the next sync.
  const host = core.host("local")!;
  while (host.phase() !== "ready") await new Promise((resolve) => setTimeout(resolve, 20));
  await host.sync();
}
void start();