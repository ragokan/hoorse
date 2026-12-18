// Dev entry for the Board's search and filters: the Board's own entry (../../dev/Entry.tsx) plus a route on
// `board.project` that records each call's input in Storage "@hoorse:dev/board-project-inputs" (a JSON array).
//   nsh test src/features/board/filters/dev/filters.test.tsx
import { effect, mount, Storage } from "nsh";
import { history } from "../../../../app/navigation/router";
import { HoorseApp } from "../../../../app";
import { withExtFixtures } from "../../../../core/ext/fixtures";
import { createFixtureCore, fixtureTransport } from "../../../../core/fixtures";
import { registerFeatures } from "../../..";
import { installBoardFixture, type BoardFixtureOptions } from "../../dev/fixture";

const BOARD_DEV_KEY = "@hoorse:dev/board";
export const PROJECT_INPUTS_KEY = "@hoorse:dev/board-project-inputs";

const core = createFixtureCore();
withExtFixtures(core);
registerFeatures(core);

async function start() {
  const stored = await Storage.getItem(BOARD_DEV_KEY).catch(() => null);
  const options = (stored ? JSON.parse(stored) : {}) as BoardFixtureOptions;
  const transport = fixtureTransport(core);
  const inputs: unknown[] = [];
  transport.addRoute((call) => {
    if (call.path !== "/api/rpc/opencode-improved/board.project") return undefined;
    inputs.push((call.body as { input?: unknown } | undefined)?.input ?? {});
    void Storage.setItem(PROJECT_INPUTS_KEY, JSON.stringify(inputs));
    return undefined;
  });
  installBoardFixture(transport, options);
  mount(() => {
    effect(() => void Storage.setItem("@hoorse:dev/board-history", JSON.stringify(history())));
    return <HoorseApp core={core} />;
  });
  const host = core.host("local")!;
  while (host.phase() !== "ready") await new Promise((resolve) => setTimeout(resolve, 20));
  await host.sync();
}
void start();
