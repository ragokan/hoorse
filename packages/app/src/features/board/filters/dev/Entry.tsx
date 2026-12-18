// Dev entry for the Board's search and filters: the Board's own entry (../../dev/Entry.tsx) plus a route on
// `board.project` that records each call's input in Storage "@hoorse:dev/board-project-inputs" (a JSON array), and,
// with Storage "@hoorse:dev/board-filters" = {"older":true}, answers as a plugin without `facets` does: no `facets` or
// `matched`, and an input with a `filter` refused, as its closed input schema does.
//   nsh test src/features/board/filters/dev/filters.test.tsx
import { effect, mount, Storage } from "nsh";
import { history } from "../../../../app/navigation/router";
import { HoorseApp } from "../../../../app";
import { withExtFixtures } from "../../../../core/ext/fixtures";
import { createFixtureCore, FakeCallError, fixtureTransport } from "../../../../core/fixtures";
import { registerFeatures } from "../../..";
import { installBoardFixture, type BoardFixtureOptions } from "../../dev/fixture";

const BOARD_DEV_KEY = "@hoorse:dev/board";
export const FILTERS_DEV_KEY = "@hoorse:dev/board-filters";
export const PROJECT_INPUTS_KEY = "@hoorse:dev/board-project-inputs";

const core = createFixtureCore();
withExtFixtures(core);
registerFeatures(core);

async function start() {
  const stored = await Storage.getItem(BOARD_DEV_KEY).catch(() => null);
  const options = (stored ? JSON.parse(stored) : {}) as BoardFixtureOptions;
  const older = ((await Storage.getItem(FILTERS_DEV_KEY).catch(() => null)) ?? "").includes('"older":true');
  const transport = fixtureTransport(core);
  const inputs: unknown[] = [];
  transport.addRoute(async (call, next) => {
    if (call.path !== "/api/rpc/opencode-improved/board.project") return undefined;
    const input = (call.body as { input?: { filter?: unknown } } | undefined)?.input;
    if (older && input?.filter !== undefined)
      throw new FakeCallError(400, { _tag: "RpcError", type: "invalid_input", message: "must NOT have additional properties" }, "must NOT have additional properties");
    inputs.push(input ?? {});
    void Storage.setItem(PROJECT_INPUTS_KEY, JSON.stringify(inputs));
    const result = await next();
    if (!older || result.body.encoding !== "json") return undefined;
    const { output } = (result.body.data as { output: Record<string, unknown> });
    const { facets: _facets, matched: _matched, ...rest } = output;
    return { ...result, body: { encoding: "json", data: { output: rest } } };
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
