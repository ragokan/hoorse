import { expect, test } from "bun:test";
import type { SessionInfo, SessionListInput } from "@opencode/client";
import { makeClient } from "../runtime/own-service.js";
import { readCatalog } from "./native-catalog.js";

function client(total: number) {
  const calls: SessionListInput[] = [];
  const session = (index: number): SessionInfo => ({
    id: `ses_${index}`,
    projectID: "project",
    location: { directory: "/fixture" },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: 0, updated: 0 },
  });
  const service = makeClient({ url: "http://catalog.invalid" });
  service.session.list = async (input, options) => {
    options?.signal?.throwIfAborted();
    if (input?.archived === undefined || input.limit === undefined)
      throw new Error("Missing catalog filters");
    calls.push(input);
    const start = input.cursor === undefined ? 0 : Number(input.cursor);
    const end = Math.min(start + input.limit, total);
    return {
      data: Array.from({ length: end - start }, (_, offset) => session(start + offset)),
      cursor: { next: end < total ? String(end) : null },
    };
  };
  return { service, calls };
}

test("every page of one archive state is read, 100 to a page, with no parent filter", async () => {
  const { service, calls } = client(250);
  const ids: string[] = [];
  await readCatalog(service, true, undefined, (session) => ids.push(session.id));
  expect(ids).toHaveLength(250);
  expect(ids[0]).toBe("ses_0");
  expect(ids.at(-1)).toBe("ses_249");
  expect(calls).toEqual([
    { archived: true, limit: 100, cursor: undefined },
    { archived: true, limit: 100, cursor: "100" },
    { archived: true, limit: 100, cursor: "200" },
  ]);
});

test("an empty catalog is one request", async () => {
  const { service, calls } = client(0);
  await readCatalog(service, false, undefined, () => {
    throw new Error("unexpected session");
  });
  expect(calls).toEqual([{ archived: false, limit: 100, cursor: undefined }]);
});

test("an aborted read rejects instead of returning the pages it had", async () => {
  const { service, calls } = client(250);
  const abort = new AbortController();
  let seen = 0;
  await expect(
    readCatalog(service, false, abort.signal, () => {
      if (++seen === 100) abort.abort(new Error("stop"));
    }),
  ).rejects.toThrow("stop");
  expect(seen).toBe(100);
  expect(calls).toHaveLength(1);
});
