// The avatar store (PLAN-v2 §1.9): one batched call per tick, initials until an image lands, an outdated host remembered
// until it reconnects, a login with no answer asked again later, and the memory cap, over a fake host.
//   nsh test src/features/board/avatar-store.test.ts
import { expect, test } from "nsh/test";
import { BOARD, type BoardAvatar } from "@hoorse/protocol/board";
import { ApiError, UnsupportedPluginMethodError, type Core, type HostStore } from "../../core";
import { AVATAR_RETRY_MS, createAvatarStore } from "./avatar-store";

type Answer = Record<string, BoardAvatar | null>;
const PNG: BoardAvatar = { mime: "image/png", data: "iVBORw0KGgo=" };
const URI = `data:image/png;base64,${PNG.data}`;

/** A reader host whose `board.avatars` answers `answer` for the logins asked; `calls` are the logins of each call. */
function fakeHost(answer: (logins: string[]) => Answer | Error = (logins) => Object.fromEntries(logins.map((login) => [login, PNG]))) {
  const calls: string[][] = [];
  let epoch = 1;
  const host = {
    id: "host-a",
    connectionEpoch: () => epoch,
    api: {
      rpc: async (method: string, input: { logins: string[] }) => {
        expect(method).toBe("board.avatars");
        calls.push(input.logins);
        const result = answer(input.logins);
        if (result instanceof Error) throw result;
        return { gh: "ok", avatars: result };
      },
    },
  } as unknown as HostStore;
  return { host, calls, reconnect: () => void epoch++ };
}

const core = {} as Core;

/** Past the microtask that flushes the queue and the call's answer. */
async function settled() {
  for (let turn = 0; turn < 12; turn++) await Promise.resolve();
}

function setup(options: { answer?: Parameters<typeof fakeHost>[0]; limit?: number } = {}) {
  const fake = fakeHost(options.answer);
  let clock = 1_000_000;
  const store = createAvatarStore({ host: () => fake.host, now: () => clock, limit: options.limit });
  return { ...fake, store, later: (ms: number) => void (clock += ms) };
}

test("the logins asked in one tick are one call, in lower case and without repeats", async () => {
  const { store, calls } = setup();
  for (const login of ["Mira", "mira", "SAM"]) store.ask(core, login);
  expect(calls).toEqual([]);
  await settled();
  expect(calls).toEqual([["mira", "sam"]]);
  expect(store.image("MIRA")).toBe(URI);
  expect(store.image("sam")).toBe(URI);
  // A later tick is another call.
  store.ask(core, "ines");
  await settled();
  expect(calls).toEqual([["mira", "sam"], ["ines"]]);
});

test("a team (org/team) is never asked: it is no user and has no image", async () => {
  const { store, calls } = setup();
  for (const login of ["northwind/core-team", "sam"]) store.ask(core, login);
  await settled();
  expect(calls).toEqual([["sam"]]);
  expect(store.image("northwind/core-team")).toBeNull();
});

test("more than 50 logins in a tick are calls of at most 50", async () => {
  const { store, calls } = setup();
  for (let index = 0; index < 120; index++) store.ask(core, `user${index}`);
  await settled();
  expect(calls.map((call) => call.length)).toEqual([BOARD.avatarsMax, BOARD.avatarsMax, 20]);
});

test("a login draws its initial until its image lands, and one with no image keeps it", async () => {
  const { store, calls } = setup({ answer: () => ({ mira: PNG, ines: null }) });
  store.ask(core, "mira");
  store.ask(core, "ines");
  expect(store.image("mira")).toBeNull();
  await settled();
  expect(store.image("mira")).toBe(URI);
  expect(store.image("ines")).toBeNull();
  // Known, with an image or without: never asked again.
  store.ask(core, "mira");
  store.ask(core, "ines");
  await settled();
  expect(calls).toHaveLength(1);
});

test("an answer that isn't an image the plugin sends is no image", async () => {
  const { store } = setup({
    answer: () => ({
      svg: { mime: "image/svg+xml", data: "PHN2Zz48L3N2Zz4=" },
      script: { mime: "image/png", data: "<script>" },
      huge: { mime: "image/png", data: "A".repeat(Math.ceil(BOARD.avatarMaxBytes / 3) * 4 + 4) },
      fine: PNG,
    }),
  });
  for (const login of ["svg", "script", "huge", "fine"]) store.ask(core, login);
  await settled();
  expect([store.image("svg"), store.image("script"), store.image("huge"), store.image("fine")]).toEqual([null, null, null, URI]);
});

test("a login the host didn't answer is asked again after ten minutes, not before", async () => {
  const { store, calls, later } = setup({ answer: (logins): Answer => (logins.includes("sam") ? {} : { mira: PNG }) });
  store.ask(core, "sam");
  await settled();
  store.ask(core, "sam");
  await settled();
  expect(calls).toHaveLength(1);
  later(AVATAR_RETRY_MS - 1);
  store.ask(core, "sam");
  await settled();
  expect(calls).toHaveLength(1);
  later(1);
  store.ask(core, "sam");
  await settled();
  expect(calls).toEqual([["sam"], ["sam"]]);
});

test("a failed call leaves its logins asked again after ten minutes", async () => {
  let fail = true;
  const { store, calls, later } = setup({ answer: (logins) => (fail ? new Error("offline") : Object.fromEntries(logins.map((login) => [login, PNG]))) });
  store.ask(core, "mira");
  await settled();
  expect(store.image("mira")).toBeNull();
  fail = false;
  store.ask(core, "mira");
  await settled();
  expect(calls).toHaveLength(1);
  later(AVATAR_RETRY_MS);
  store.ask(core, "mira");
  await settled();
  expect(calls).toHaveLength(2);
  expect(store.image("mira")).toBe(URI);
});

test("an outdated host is remembered until it reconnects: initials, and no call again", async () => {
  for (const refused of [new UnsupportedPluginMethodError("board.avatars"), new ApiError("not allowed", 403, "not_allowed")]) {
    let outdated = true;
    const { store, calls, reconnect } = setup({
      answer: (logins) => (outdated ? refused : Object.fromEntries(logins.map((login) => [login, PNG]))),
    });
    store.ask(core, "mira");
    await settled();
    expect(calls).toHaveLength(1);
    expect(store.image("mira")).toBeNull();
    store.ask(core, "mira");
    store.ask(core, "sam");
    await settled();
    expect(calls).toHaveLength(1);
    // The host comes back updated.
    outdated = false;
    reconnect();
    store.ask(core, "mira");
    await settled();
    expect(calls).toHaveLength(2);
    expect(store.image("mira")).toBe(URI);
  }
});

test("with no reader host nothing is asked, and the login is asked once a host is there", async () => {
  const fake = fakeHost();
  let host: HostStore | null = null;
  const store = createAvatarStore({ host: () => host });
  store.ask(core, "mira");
  await settled();
  expect(fake.calls).toEqual([]);
  host = fake.host;
  store.ask(core, "mira");
  await settled();
  expect(fake.calls).toEqual([["mira"]]);
});

test("it keeps the logins used last: the one used longest ago goes, and is asked again", async () => {
  const { store, calls } = setup({ limit: 3 });
  for (const login of ["a", "b", "c"]) store.ask(core, login);
  await settled();
  expect(calls).toHaveLength(1);
  // b is used again, so a is the oldest; d pushes it out.
  store.image("b");
  store.ask(core, "d");
  await settled();
  expect(calls).toEqual([["a", "b", "c"], ["d"]]);
  store.ask(core, "b");
  store.ask(core, "c");
  await settled();
  expect(calls).toHaveLength(2);
  store.ask(core, "a");
  await settled();
  expect(calls).toEqual([["a", "b", "c"], ["d"], ["a"]]);
});

test("an image that won't draw is dropped for its login, which isn't asked again", async () => {
  const { store, calls } = setup();
  store.ask(core, "mira");
  await settled();
  expect(store.image("mira")).toBe(URI);
  store.broken("Mira");
  expect(store.image("mira")).toBeNull();
  store.ask(core, "mira");
  await settled();
  expect(calls).toHaveLength(1);
});
