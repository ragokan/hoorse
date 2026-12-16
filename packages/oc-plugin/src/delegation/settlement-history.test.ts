import type { OwnServiceClient } from "../runtime/own-service";
import { beforeEach, expect, mock, test } from "bun:test";
import type { Context } from "@opencode/plugin/promise/plugin";
import { memoryStorage, withoutJobs } from "./fixture-state";

interface Row {
  id: string;
  parentID?: string;
  outcome?: string;
  time: { idle?: number; archived?: number };
}

const sessions = new Map<string, Row>();
const queued = new Set<string>();
const busy = new Set<string>();
let reads: string[] = [];

function row(id: string, parentID: string | undefined, state: "done" | "live" | "archived") {
  sessions.set(id, {
    id,
    ...(parentID === undefined ? {} : { parentID }),
    ...(state === "live" ? {} : { outcome: "succeeded" }),
    time: { idle: 1, ...(state === "archived" ? { archived: 2 } : {}) },
  });
}

const client = {
  session: {
    get: async ({ sessionID }: { sessionID: string }) => {
      const found = sessions.get(sessionID);
      if (!found) throw Object.assign(new Error("missing"), { _tag: "SessionNotFoundError" });
      return found;
    },
    active: async () => Object.fromEntries([...busy].map((id) => [id, { type: "busy" }])),
    list: async (input: {
      parentID?: string;
      archived?: boolean;
      cursor?: string;
      limit?: number;
    }) => {
      reads.push(`${input.parentID ?? "*"}:${input.archived}`);
      const matching = [...sessions.values()].filter(
        (session) =>
          (input.parentID === undefined || session.parentID === input.parentID) &&
          (input.archived === undefined ||
            (session.time.archived !== undefined) === input.archived),
      );
      const start = Number(input.cursor ?? 0);
      const data = matching.slice(start, start + 100);
      return {
        data,
        cursor: { next: start + 100 < matching.length ? String(start + 100) : null },
      };
    },
    inbox: {
      list: async ({ sessionID }: { sessionID: string }) =>
        queued.has(sessionID) ? [{ id: "input", type: "user" }] : [],
    },
    form: { list: async () => [] },
  },
  permission: { list: async () => [] },
  experimental: { job: { list: async () => [] } },
} as unknown as OwnServiceClient;
mock.module("./service.js", () => ({ ownService: async () => client, meetsMinimum: () => true }));

const { observeDescendants } = await import("./settlement.js");
const { observedSubtree, subtree } = await import("./ancestry.js");

const data = new Map<string, unknown>();
/** The prefix of every storage page requested, to measure what a pass reads. */
const pages: string[] = [];
const storage = memoryStorage(data);
const ctx = {
  storage: {
    ...storage,
    get: async (key: string) => (key === "delegation/host-id" ? "local" : storage.get(key)),
    scan: async (options: { prefix: string }) => {
      pages.push(options.prefix);
      return storage.scan(options);
    },
  },
} as unknown as Context;

beforeEach(() => {
  sessions.clear();
  queued.clear();
  busy.clear();
  data.clear();
  pages.length = 0;
  reads = [];
  row("root", undefined, "done");
});

function observe(notification: boolean) {
  return observeDescendants(
    ctx,
    client,
    "root",
    withoutJobs(Object.fromEntries([...busy].map((id) => [id, { type: "busy" }])) as never),
    new AbortController().signal,
    notification,
  );
}

test("a live descendant under an archived intermediate is part of the notification subtree", async () => {
  row("middle", "root", "archived");
  row("leaf", "middle", "live");
  const members = await subtree(
    "root",
    new AbortController().signal,
    256,
    client as OwnServiceClient,
  );
  expect(members.map((member) => member.id)).toEqual(["leaf"]);
});

test("settlement sees running and queued work below an archived intermediate", async () => {
  row("middle", "root", "archived");
  row("leaf", "middle", "done");
  expect(await observe(true)).toMatchObject({ running: false, unknown: false });
  busy.add("leaf");
  expect(await observe(true)).toMatchObject({ running: true });
  busy.clear();
  queued.add("leaf");
  expect(await observe(true)).toMatchObject({ unknown: true });
});

test("archived history with no live descendants is traversed without counting or inspecting it", async () => {
  row("middle", "root", "archived");
  row("leaf", "middle", "done");
  for (let index = 0; index < 300; index++) row(`old-${index}`, "middle", "archived");
  expect(await observe(true)).toMatchObject({ running: false, unknown: false });
  expect(reads.every((read) => read.startsWith("*:"))).toBe(true);
  expect(reads.length).toBeLessThanOrEqual(15);
});

test("an unarchived tree without archived parents reads no archived rows", async () => {
  row("child", "root", "done");
  expect(await observe(true)).toMatchObject({ unknown: false });
  expect(reads.some((read) => read.endsWith(":true"))).toBe(false);
});

for (const archivedLeaf of [true, false])
  test(`wait and status prove a parent with 300 finished ${archivedLeaf ? "archived" : "unarchived"} descendants`, async () => {
    for (let index = 0; index < 300; index++)
      row(`old-${index}`, "root", archivedLeaf ? "archived" : "done");
    expect(await observe(false)).toMatchObject({ running: false, unknown: false });
    if (!archivedLeaf) {
      queued.add("old-299");
      expect(await observe(false)).toMatchObject({ unknown: true });
      queued.clear();
      busy.add("old-299");
      expect(await observe(false)).toMatchObject({ running: true });
    }
  });

test("wait and status find a live descendant below archived history", async () => {
  for (let index = 0; index < 300; index++) row(`old-${index}`, "root", "archived");
  row("leaf", "old-7", "live");
  busy.add("leaf");
  expect(await observe(false)).toMatchObject({ running: true });
  busy.clear();
  queued.add("leaf");
  expect(await observe(false)).toMatchObject({ unknown: true });
});

test("an exact walk that outgrows its call budget switches to flat discovery", async () => {
  let parent = "root";
  for (let index = 0; index < 200; index++) {
    row(`chain-${index}`, parent, "done");
    parent = `chain-${index}`;
  }
  const signal = new AbortController().signal;
  const members = await observedSubtree(client, "root", signal, 256);
  expect(members).toHaveLength(200);
  // Two sequential list calls per parent would be 400: the walk gives up long before that.
  expect(reads.length).toBeLessThanOrEqual(70);
  expect(reads.some((read) => read.startsWith("*:"))).toBe(true);
});

test("a tree within the call budget keeps the exact walk, archived members included", async () => {
  row("kept", "root", "archived");
  for (let index = 0; index < 10; index++) row(`child-${index}`, "root", "done");
  const members = await observedSubtree(client, "root", new AbortController().signal, 256);
  expect(members.map((member) => member.id)).toContain("kept");
  expect(reads.every((read) => !read.startsWith("*:"))).toBe(true);
});

test("more than 256 unfinished descendants stay unobservable", async () => {
  for (let index = 0; index < 300; index++) row(`live-${index}`, "root", "live");
  expect(await observe(false)).toMatchObject({ unknown: true });
  expect(await observe(true)).toMatchObject({ unknown: true });
});
