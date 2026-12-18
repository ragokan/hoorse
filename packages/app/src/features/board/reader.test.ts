// The Board's one reader (PLAN-v2 §1.18): the connected host that keeps the Board fresh, else local, else the first
// connected host; the Board alerts follow it, and each host is asked once per connection.
//   nsh test src/features/board/reader.test.ts
import { expect, test } from "nsh/test";
import { createFixtureCore, fixtureLink, fixtureTransport } from "../../core/fixtures";
import { boardAlertsOn } from "../push/board-alerts";
import { installBoardFixture } from "./dev/fixture";
import { boardReaderHost, hostRefreshes } from "./store";

async function until(done: () => boolean, what: string) {
  for (let i = 0; i < 500; i++) {
    if (done()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${what}`);
}

test("the reader is the host that keeps the Board fresh once it has answered, and the alerts follow it", async () => {
  const core = createFixtureCore({ offlineHost: true });
  installBoardFixture(fixtureTransport(core, "local"), {});
  const remote = fixtureTransport(core, "buildbox");
  let asked = 0;
  // Ahead of the Board fixture's own handler, which answers first.
  remote.addRpcHandler((method) => {
    if (method === "board.sources.get") asked++;
    return undefined;
  });
  installBoardFixture(remote, { refresh: true });
  const link = fixtureLink(core, "buildbox");
  await until(() => core.host("local")!.phase() === "ready", "the local host");
  await until(() => link.status() === "offline", "the second host to drop");
  link.setStatus("online");
  await until(() => core.host("buildbox")!.connected() && core.host("buildbox")!.phase() === "ready", "the second host");

  // Until its answer arrives nothing says buildbox keeps the Board fresh: the local host reads.
  expect(boardReaderHost(core)?.id).toBe("local");
  await until(() => hostRefreshes("buildbox"), "the probe's answer");
  expect(boardReaderHost(core)?.id).toBe("buildbox");
  expect(boardAlertsOn(core, "buildbox")).toBe(true);
  expect(boardAlertsOn(core, "local")).toBe(false);
  // Asked once per connection, however often the reader is asked for.
  for (let i = 0; i < 5; i++) boardReaderHost(core);
  expect(asked).toBe(1);

  // Offline it cannot read: the local host does, and the alerts move with it.
  link.setStatus("offline");
  await until(() => !core.host("buildbox")!.connected(), "the second host to drop");
  expect(boardReaderHost(core)?.id).toBe("local");
  expect(boardAlertsOn(core, "local")).toBe(true);
  expect(boardAlertsOn(core, "buildbox")).toBe(false);
});
