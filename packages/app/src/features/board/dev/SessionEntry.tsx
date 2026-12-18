// Dev entry for Start session in the whole app: the app over the fixture host, which starts a session from the Board fake source's
// example issue (#387, in the aurora folder) once the host is ready, as the item menu's first row does. For actions.screens.test.tsx.
//   nsh build src/features/board/dev/SessionEntry.tsx -o .nsh/board-session-out
import { mount } from "nsh";
import { HoorseApp } from "../../../app/root";
import { createFixtureCore, fixtureTransport } from "../../../core/fixtures";
import { registerFeatures } from "../..";
import { bindStartCore, startSession } from "../actions/start";
import { boardApi } from "../api";
import { BOARD_FIXTURE, installBoardFixture } from "./fixture";

const core = createFixtureCore({ offlineHost: false });

async function start() {
  const host = core.host("local")!;
  while (host.phase() !== "ready") await new Promise((resolve) => setTimeout(resolve, 20));
  installBoardFixture(fixtureTransport(core));
  bindStartCore(core);
  const item = (await boardApi(host).item({ ref: BOARD_FIXTURE.startRef })).item;
  if (!item) throw new Error("The fake Board source has no start example.");
  // Let the app show its first screen first.
  await new Promise((resolve) => setTimeout(resolve, 600));
  await startSession({ hostId: "local", folder: BOARD_FIXTURE.folder, item, host });
}
void start();

registerFeatures(core);
mount(() => <HoorseApp core={core} />);
