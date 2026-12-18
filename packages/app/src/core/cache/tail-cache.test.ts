// Larger kept pages, the phone/web cap, and corrupt pages: tail-store.ts and its tests.
import { describe, expect, test } from "nsh/test";
import { createFixtureCore, fixtureIds, fixtureTransport } from "../fixtures";
import { testSession, until } from "../fixtures/test-helpers";
import type { CachedSession } from "./tail-store";
import { createTailStore, TAIL_CHARS, TAIL_ENTRIES, TAIL_ENTRY_CHARS } from "./tail-store";
import { deviceTailStorage, fileTails, memoryTailStorage, PHONE_TAIL_CHARS, type TailFiles } from "./tail-storage";
import type { MessageInfo, SessionInfo } from "../types";

const NOW = Date.parse("2026-12-01T12:00:00Z");
const tailKey = (id: string) => `opencode-tails:local:tail:${id}`;
const bigText = "x".repeat(1_400_000);

function page(id: string, updated: number, text = "Hello"): CachedSession {
  return {
    info: testSession(id, { time: { created: 1, updated } }),
    messages: [{ id: `msg_${id}`, type: "user", text, time: { created: 1 } } as unknown as MessageInfo],
    inbox: [],
    hasOlder: false,
  };
}

describe("kept chat pages", () => {
  test("keeps a page of about 1.4 MB and answers it from a new store (after a restart)", async () => {
    const storage = memoryTailStorage();
    const stored = page("ses_big", 7, bigText);
    const raw = JSON.stringify(stored);
    expect(raw.length).toBeGreaterThan(1024 * 1024);
    expect(raw.length).toBeLessThanOrEqual(TAIL_ENTRY_CHARS);
    await createTailStore({ storage, key: "h" }).put([stored]);
    expect(storage.values.has("opencode-tails:h:tail:ses_big")).toBe(true);
    const reopened = createTailStore({ storage, key: "h" });
    expect(await reopened.get("ses_big", 7)).toEqual(stored);
  });

  test("web and a phone without a data folder keep 1 MB per host and 1 MB per page", async () => {
    const web = deviceTailStorage(null, "web")!;
    expect(web.chars()).toBe(PHONE_TAIL_CHARS);
    const webStorage = memoryTailStorage();
    const webStore = createTailStore({ storage: webStorage, key: "h", chars: web.chars });
    await webStore.put([page("big", 1, "x".repeat(1_100_000)), page("big2", 2, "x".repeat(1_100_000))]);
    expect(webStorage.values.size).toBe(0);
    await webStore.put([page("fits", 3, "x".repeat(800_000))]);
    expect(webStore.stored("fits")).toBe(3);
    await webStore.put([page("next", 4, "x".repeat(800_000))]);
    expect(webStore.stored("fits")).toBe(undefined);
    expect(webStore.stored("next")).toBe(4);

    // A phone whose files refuse its call falls back to Storage with the same 1 MB budgets.
    const phoneStorage = memoryTailStorage();
    const refused = Object.assign(new Error("unavailable"), { code: "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM" });
    const files = {
      mkdir: async () => {
        throw refused;
      },
      readFile: async () => {
        throw refused;
      },
      writeFile: async () => {
        throw refused;
      },
      readdir: async () => {
        throw refused;
      },
      unlink: async () => {
        throw refused;
      },
    } as unknown as TailFiles;
    const phone = fileTails({ dir: "/data/opencode-tails", storage: phoneStorage, files });
    expect(await phone.storage.getItem("opencode-tails:p:index")).toBe(null);
    expect(phone.chars()).toBe(PHONE_TAIL_CHARS);
    const phoneStore = createTailStore({ storage: phone.storage, key: "p", chars: phone.chars });
    await phoneStore.put([page("big", 1, "x".repeat(1_100_000))]);
    expect(phoneStore.stored("big")).toBe(undefined);
    await phoneStore.put([page("ok", 2, "x".repeat(800_000))]);
    expect(phoneStore.stored("ok")).toBe(2);
  });

  test("on the web the file store makes one file call at a time, as NSH's web runtime allows", async () => {
    // NSH's web runtime holds its whole 64 MiB file budget while a read runs (nsh-core runtime/fs.rs read): a call made
    // meanwhile fails with ERR_NSH_QUOTA_EXCEEDED. A launch reads the replica, the kept values and the page index at once.
    const values = new Map([["/data/opencode-tails/opencode-kept%3Ah%3Aa", "{}"], ["/data/opencode-tails/opencode-kept%3Ah%3Ab", "[]"]]);
    let busy = false;
    const one = async <Value,>(call: () => Value): Promise<Value> => {
      if (busy) throw Object.assign(new Error("fs exceeded the per-runtime limit"), { code: "ERR_NSH_QUOTA_EXCEEDED" });
      busy = true;
      await new Promise((resolve) => setTimeout(resolve, 5));
      busy = false;
      return call();
    };
    const files = {
      mkdir: () => one(() => undefined),
      readFile: (path: string) =>
        one(() => {
          const value = values.get(path);
          if (value === undefined) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
          return value;
        }),
      writeFile: (path: string, data: string) => one(() => void values.set(path, data)),
      readdir: () => one(() => [...values.keys()].map((path) => path.slice("/data/opencode-tails/".length))),
      unlink: (path: string) => one(() => void values.delete(path)),
    } as unknown as TailFiles;
    const web = fileTails({ dir: "/data/opencode-tails", storage: memoryTailStorage(), files, oneAtATime: true });
    const [a, b, missing, keys] = await Promise.all([
      web.storage.getItem("opencode-kept:h:a"),
      web.storage.getItem("opencode-kept:h:b"),
      web.storage.getItem("opencode-replica:h:v3:data"),
      web.storage.getAllKeys(),
      web.storage.setMany({ "opencode-kept:h:c": "1" }),
    ]);
    expect([a, b, missing]).toEqual(["{}", "[]", null]);
    expect([...keys].sort()).toEqual(["opencode-kept:h:a", "opencode-kept:h:b"]);
    expect(values.get("/data/opencode-tails/opencode-kept%3Ah%3Ac")).toBe("1");
  });

  test("the data folder is created for its owner alone", async () => {
    const made: unknown[] = [];
    const files = {
      mkdir: async (path: string, options: unknown) => void made.push([path, options]),
      readFile: async () => {
        throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      },
      writeFile: async () => {},
      readdir: async () => [],
      unlink: async () => {},
    } as unknown as TailFiles;
    const device = fileTails({ dir: "/data/opencode-tails", storage: memoryTailStorage(), files });
    await device.storage.setMany({ "opencode-kept:h:a": "{}" });
    expect(made).toEqual([["/data/opencode-tails", { recursive: true, mode: 0o700 }]]);
  });

  test("the file store keeps the 16 MB host budget and 20-entry bound at the larger page cap", async () => {
    const storage = memoryTailStorage();
    const dir = "/data/opencode-tails";
    const files = {
      mkdir: async () => {},
      readFile: async (path: string) => {
        const value = storage.values.get(path);
        if (value === undefined) throw Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" });
        return value;
      },
      writeFile: async (path: string, data: string) => void storage.values.set(path, data),
      readdir: async () => [...storage.values.keys()].filter((path) => path.startsWith(dir + "/")).map((path) => path.slice(dir.length + 1)),
      unlink: async (path: string) => void storage.values.delete(path),
    } as unknown as TailFiles;
    const device = fileTails({ dir, storage: memoryTailStorage(), files });
    expect(device.chars()).toBe(TAIL_CHARS);
    let clock = 0;
    const store = createTailStore({ storage: device.storage, key: "h", chars: device.chars, now: () => ++clock });
    // 1.9 MB pages fit the 2 MB page cap, and the 16 MB host budget holds eight of them.
    for (let index = 0; index < 9; index++) await store.put([page(`large${index}`, 1, "x".repeat(1_900_000))]);
    expect(store.stored("large0")).toBe(undefined);
    expect(store.stored("large8")).toBe(1);
    expect(TAIL_ENTRIES).toBe(20);
    for (let index = 0; index < 20; index++) await store.put([page(`small${index}`, 1)]);
    expect(store.stored("large8")).toBe(undefined);
    expect(store.stored("small19")).toBe(1);
  });

  test("a truncated or mismatched page is removed from storage and index", async () => {
    const storage = memoryTailStorage();
    await createTailStore({ storage, key: "h" }).put([page("a", 1), page("b", 1)]);
    const indexKey = "opencode-tails:h:index";
    const named = () => Object.keys((JSON.parse(storage.values.get(indexKey)!) as { entries: Record<string, unknown> }).entries);
    storage.values.set("opencode-tails:h:tail:a", '{"info":{"id":"a"');
    const store = createTailStore({ storage, key: "h" });
    expect(await store.get("a", 1)).toBe(null);
    expect(storage.values.has("opencode-tails:h:tail:a")).toBe(false);
    expect(named()).toEqual(["b"]);
    // A syntactically valid page of another chat under this key is never used either.
    const other = page("elsewhere", 1);
    storage.values.set("opencode-tails:h:tail:b", JSON.stringify({ ...other, info: { ...other.info, id: "elsewhere" } }));
    expect(await store.get("b", 1)).toBe(null);
    expect(storage.values.has("opencode-tails:h:tail:b")).toBe(false);
    expect(named()).toEqual([]);
  });
});

describe("big kept page through the fixture host", () => {
  function addChat(fake: ReturnType<typeof fixtureTransport>, id: string, reply: string) {
    const base = fake.sessions.get(fixtureIds.idle)!;
    const info: SessionInfo = { ...base, id, title: id, time: { ...base.time, created: NOW - 3_600_000, updated: NOW - 3_599_000 } };
    const messages: MessageInfo[] = [
      { id: `msg_${id}_prompt`, type: "user", text: "Explain", time: { created: NOW - 3_600_000 } },
      {
        id: `msg_${id}_reply`,
        type: "assistant",
        content: [{ type: "text", text: reply }],
        time: { created: NOW - 3_599_000, completed: NOW - 3_598_000 },
        finish: "stop",
      } as unknown as MessageInfo,
    ];
    fake.sessions.set(id, info);
    fake.timelines.set(id, { messages, pending: [], info });
  }
  async function keepPage(storage: ReturnType<typeof memoryTailStorage>, id: string, reply: string) {
    const core = createFixtureCore({ offlineHost: false, now: NOW, tails: storage });
    const fake = fixtureTransport(core);
    addChat(fake, id, reply);
    const host = core.host("local")!;
    await until(() => host.phase() === "ready", "the host");
    const timeline = host.openSession(id);
    await until(() => timeline.state() === "ready", "the chat");
    timeline.release();
    await until(() => storage.values.has(tailKey(id)), "the kept page");
    core.dispose();
    const raw = storage.values.get(tailKey(id))!;
    return { raw, kept: JSON.parse(raw) as CachedSession };
  }

  test("a 1.4 MB page is kept and opens with rows before the host's read answers, after a restart", async () => {
    const storage = memoryTailStorage();
    const id = "ses_big_page";
    const { raw, kept } = await keepPage(storage, id, bigText);
    expect(raw.length).toBeGreaterThan(1024 * 1024);
    expect(raw.length).toBeLessThanOrEqual(TAIL_ENTRY_CHARS);

    const core = createFixtureCore({ offlineHost: false, now: NOW, tails: storage });
    const fake = fixtureTransport(core);
    addChat(fake, id, bigText);
    const host = core.host("local")!;
    await until(() => host.phase() === "ready", "the host");
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    fake.addRoute(async (_call, next) => {
      await gate;
      return next();
    });
    const timeline = host.openSession(id);
    await until(() => timeline.messages().length > 0, "the kept page on screen");
    expect(timeline.messages().map((message) => message.id)).toEqual(kept.messages.map((message) => message.id));
    expect(timeline.state()).toBe("loading");
    release();
    await until(() => timeline.state() === "ready", "the host's read");
    const pageReads = fake.calls.filter(
      (call) => call.method === "GET" && call.path === `/api/session/${id}/message` && String(call.query?.limit) === "20",
    );
    expect(pageReads).toHaveLength(0);
    timeline.release();
    core.dispose();
  });

  test("a truncated page falls back silently to a fresh read and is removed", async () => {
    const storage = memoryTailStorage();
    const id = "ses_corrupt";
    const { raw } = await keepPage(storage, id, "Hello");
    storage.values.set(tailKey(id), raw.slice(0, 60));

    const core = createFixtureCore({ offlineHost: false, now: NOW, tails: storage });
    const fake = fixtureTransport(core);
    addChat(fake, id, "Hello");
    const host = core.host("local")!;
    await until(() => host.phase() === "ready", "the host");
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    let pageReads = 0;
    fake.addRoute(async (call, next) => {
      if (call.method === "GET" && call.path === `/api/session/${id}/message` && String(call.query?.limit) === "20") {
        pageReads++;
        await gate;
      }
      return next();
    });
    const timeline = host.openSession(id);
    await until(() => pageReads > 0, "the fresh page read");
    expect(storage.values.has(tailKey(id))).toBe(false);
    expect(Object.keys((JSON.parse(storage.values.get("opencode-tails:local:index")!) as { entries: Record<string, unknown> }).entries)).not.toContain(id);
    release();
    await until(() => timeline.state() === "ready", "the fresh page");
    expect(timeline.messages().length).toBeGreaterThan(0);
    timeline.release();
    core.dispose();
  });
});
