import { expect, mock, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { memoryContext } from "../runtime/fixtures/storage.js";
import { fakeClient } from "./fixture-client.js";
import { testSession } from "./fixture-state.js";
import { removeAfter } from "../../test-utils/remove-after";

const sessions = new Map<string, ReturnType<typeof testSession>>();
const unarchived: string[] = [];
const client = fakeClient(sessions, {
  session: {
    update: async ({ sessionID }) => {
      unarchived.push(sessionID);
    },
  },
});
await mock.module("./service.js", () => ({ ownService: async () => client }));
const { unarchiveAutomaticChild } = await import("./state.js");

test("only a child an older version archived on its own is revived", async () => {
  const directory = await mkdtemp(join(tmpdir(), "unarchive-automatic-"));
  const data = new Map<string, unknown>([["delegation/automatic-archive/auto", 5]]);
  const ctx = memoryContext(data);
  for (const id of ["auto", "manual"])
    sessions.set(id, testSession({ id, location: { directory }, time: { archived: 5 } }));
  using _removal = removeAfter(directory);
  await expect(unarchiveAutomaticChild(ctx, "manual")).rejects.toThrow("explicitly archived");
  expect(unarchived).toEqual([]);
  await unarchiveAutomaticChild(ctx, "auto");
  expect(unarchived).toEqual(["auto"]);
  expect(data.size).toBe(0);
});
