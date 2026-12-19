import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { improvedPlugin, requests } from "../../test-utils/fixtures";
import { startOpenCode, type OpenCodeService } from "../../test-utils/opencode";
import { startFakeModel } from "../../test-utils/opencode-model";
import { installBoardGh, prNode, type BoardGh } from "./fixtures";
import type { BoardMineResponse, BoardSourcesResponse } from "./shared";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

// Today's UTC midnight: the refresh rolls a device's `since` forward by whole days to now (rollSince), so a fixed
// past day would leave the refresh writing a newer key than the one this test reads.
const SINCE = new Date().setUTCHours(0, 0, 0, 0);
const authored = (number: number) => ({
  login: "octo",
  mine: { authored: [prNode({ number, repo: "acme-co/acme-web", title: `Pull ${number}` })] },
});
const mines = (gh: BoardGh) => gh.ops().filter((op) => op === "BoardMine").length;

/** An OpenCode with the plugin and `boardRefresh` on, over a fake GitHub, with the loop shortened to a second or two. */
async function boot(options: Record<string, boolean> = { boardRefresh: true }) {
  const root = await mkdtemp(join(tmpdir(), "board-refresh-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const gh = installBoardGh(join(root, "bin"), authored(7));
  cleanups.push(() => gh.stop());
  const model = startFakeModel({ turns: [{ text: "ok" }] });
  cleanups.push(() => model.stop());
  const service: OpenCodeService = await startOpenCode({
    config: model.config,
    // The plugin as the live host configures it, with the option.
    plugins: [{ package: new URL(improvedPlugin).pathname, options }],
    plain: {
      env: {
        ...gh.env,
        OPENCODE_IMPROVED_BOARD_REFRESH_FIRST_MS: "300",
        OPENCODE_IMPROVED_BOARD_REFRESH_EVERY_MS: "1000",
        OPENCODE_IMPROVED_BOARD_REFRESH_SKIP_MS: "0",
      },
    },
  });
  cleanups.push(() => service.stop());
  const api = requests(service);
  const mine = (): Promise<BoardMineResponse> =>
    api.rpc(service.directory, "board.mine", { since: SINCE });
  const sources = (): Promise<BoardSourcesResponse> =>
    api.rpc(service.directory, "board.sources.get", {});
  return { gh, service, mine, sources };
}

async function until(label: string, done: () => boolean, ms = 20_000) {
  const deadline = Date.now() + ms;
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await Bun.sleep(100);
  }
}

test("a device's read starts the refresh, which keeps reading after OpenCode unloads every Location", async () => {
  const { gh, service, mine } = await boot();
  await mine();
  // Asked for: the loop reads it again by itself.
  await until("the loop's reads", () => mines(gh) >= 3);
  await service.client.debug.location.evict({ location: { directory: service.directory } });
  // OpenCode's idle unload ends a Location's plugin; the refresh is the process's, and goes on.
  await Bun.sleep(500);
  const unloaded = mines(gh);
  await until("a read after the unload", () => mines(gh) >= unloaded + 2);
  // A new pull request on GitHub is in the next answer, from the refresh's reading.
  gh.set(authored(8));
  await until("the refresh to see it", () => mines(gh) >= unloaded + 4);
  const answer = await mine();
  expect(answer.entries.map((entry) => entry.item.number)).toEqual([8]);
  expect(answer.stale).toBe(false);
}, 90_000);

test("board.sources.get says refresh on a host that runs the loop, and says nothing on one that doesn't", async () => {
  const on = await boot();
  expect((await on.sources()).refresh).toBe(true);
  const off = await boot({});
  const answer = await off.sources();
  expect(answer.rev).toBe(0);
  expect("refresh" in answer).toBe(false);
}, 90_000);
