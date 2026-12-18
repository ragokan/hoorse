// The Dashboard's cards on the daemon: each person gets the cards of the agents they see, and an edit reaches the agent's file.
import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DaemonExtensionContext } from "../../packages/server/src/server/extension";
import { createTrustmeExtension } from "./extension";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const card = (id: string, size = "small") => ({
  id,
  kind: "note",
  title: "Title " + id,
  size,
  props: { value: "text " + id },
  updatedAt: 1,
});

async function start() {
  const root = await mkdtemp(join(tmpdir(), "trustme-cards-daemon-"));
  roots.push(root);
  await mkdir(join(root, "daemon"), { recursive: true });
  await writeFile(
    join(root, "daemon", "people.json"),
    JSON.stringify({
      access: { team: "household.cloudflareaccess.com", aud: ["aud"] },
      local: "sam",
      people: [
        { id: "sam", name: "Sam" },
        { id: "robin", name: "Robin" },
      ],
    }),
  );
  // Sam's agent (every folder in agents/ is the local person's until shared): two cards.
  const garden = join(root, "agents", "garden");
  await mkdir(garden, { recursive: true });
  await writeFile(
    join(garden, "dashboard-cards.json"),
    JSON.stringify({ cards: [card("a"), card("b"), card("c")] }),
  );
  const published: unknown[] = [];
  const extension = createTrustmeExtension({ root });
  const bridge = {
    async forward() {
      return {
        payload: {
          requestId: "",
          status: 404,
          headers: {},
          body: { encoding: "empty" },
          error: null,
        },
      };
    },
    publish: (event: unknown) => published.push(event),
    observeEvents: () => () => undefined,
  };
  await extension.start!({
    hoorseHome: join(root, "daemon"),
    serverId: "srv",
    daemonVersion: "0.0.0",
    e2eePublicKey: null,
    bridge: bridge as unknown as DaemonExtensionContext["bridge"],
    logger: { warn() {}, info() {} } as unknown as DaemonExtensionContext["logger"],
    disconnect() {},
  });
  const rpc = (who: string, method: string, input: unknown = {}) =>
    extension.openCodeScope!(who)!.answer!({
      type: "opencode.call.request",
      requestId: "r",
      method: "POST",
      path: `/api/rpc/opencode-improved/${method}`,
      body: { input },
    }) as Promise<{ status: number; body: { output?: unknown; error?: string } }>;
  const ids = async (who: string) =>
    (
      (await rpc(who, "trustme.cards.list")).body.output as {
        cards: { id: string; directory: string }[];
      }
    ).cards.map((entry) => entry.id);
  const stored = async () =>
    (
      JSON.parse(await readFile(join(garden, "dashboard-cards.json"), "utf8")) as {
        cards: { id: string; size: string }[];
      }
    ).cards;
  return { garden, rpc, ids, stored, published };
}

test("a person gets the cards of the agents they see, with the agent's folder; the others' agents' cards stay hidden", async () => {
  const { garden, rpc, ids } = await start();
  expect(await ids("sam")).toEqual(["a", "b", "c"]);
  const listed = (await rpc("sam", "trustme.cards.list")).body.output as {
    cards: { directory: string; size: string }[];
  };
  expect(listed.cards[0]).toMatchObject({ directory: garden, size: "small" });
  expect(await ids("robin")).toEqual([]);
});

test("a person removes, resizes and moves a card of an agent they see; the file follows and the daemon says so", async () => {
  const { garden, rpc, ids, stored, published } = await start();
  const edit = (input: Record<string, unknown>) =>
    rpc("sam", "trustme.cards.edit", { directory: garden, ...input });
  expect((await edit({ op: "size", id: "b", size: "large" })).status).toBe(200);
  expect((await stored()).find((entry) => entry.id === "b")?.size).toBe("large");
  expect((await edit({ op: "move", id: "c", direction: "earlier" })).status).toBe(200);
  expect(await ids("sam")).toEqual(["a", "c", "b"]);
  expect((await edit({ op: "remove", id: "a" })).status).toBe(200);
  expect(await ids("sam")).toEqual(["c", "b"]);
  expect(
    published.filter((event) => (event as { type: string }).type === "trustme.cards.changed"),
  ).toHaveLength(3);
});

test("an edit is refused for an agent the person doesn't see, an unknown card, or a malformed edit, and changes nothing", async () => {
  const { garden, rpc, stored, published } = await start();
  expect(
    await rpc("robin", "trustme.cards.edit", { directory: garden, op: "remove", id: "a" }),
  ).toEqual({
    status: 400,
    body: { error: "No such agent" },
  });
  expect(
    (await rpc("sam", "trustme.cards.edit", { directory: garden, op: "remove", id: "nope" })).body
      .error,
  ).toBe("No such card");
  expect(
    (
      await rpc("sam", "trustme.cards.edit", {
        directory: garden,
        op: "move",
        id: "a",
        direction: "earlier",
      })
    ).body.error,
  ).toBe("No such card");
  expect(
    (
      await rpc("sam", "trustme.cards.edit", {
        directory: garden,
        op: "size",
        id: "a",
        size: "huge",
      })
    ).body.error,
  ).toContain("size");
  expect(
    (await rpc("sam", "trustme.cards.edit", { directory: garden, op: "explode", id: "a" })).body
      .error,
  ).toContain("op");
  expect((await stored()).map((entry) => entry.id)).toEqual(["a", "b", "c"]);
  expect(published).toEqual([]);
});
