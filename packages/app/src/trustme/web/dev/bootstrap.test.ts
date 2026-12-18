// The web shell's bootstrap read: the response the page asked for as it parsed is taken once, and a failed one is asked again.
import { expect, test } from "nsh/test";
import { fetchBootstrap } from "../bootstrap";

// The name trustme/web/static/trustme-early.js keeps the page's pending read under.
const EARLY_BOOTSTRAP_KEY = "__trustmeBootstrap";

const body = {
  serverId: "srv_1",
  // 43 base64url characters of a 32-byte key (all zero bits).
  e2eePublicKey: "A".repeat(43),
  daemonVersion: "1.2.3",
  me: { id: "sam", name: "Sam", seesAll: false },
};

const answer = (status: number, json: unknown = body) =>
  ({ ok: status >= 200 && status < 300, status, json: async () => json }) as unknown as Response;

type Page = { [EARLY_BOOTSTRAP_KEY]?: Promise<Response> };

/** Runs `run` with the global fetch counting its calls and answering `reply`, and the page's early read as given. */
async function withPage(early: Promise<Response> | undefined, reply: () => Response, run: (asked: () => number) => Promise<void>) {
  const page = globalThis as Page;
  const realFetch = globalThis.fetch;
  let asked = 0;
  globalThis.fetch = (async () => {
    asked++;
    return reply();
  }) as typeof fetch;
  if (early) page[EARLY_BOOTSTRAP_KEY] = early;
  try {
    await run(() => asked);
  } finally {
    globalThis.fetch = realFetch;
    delete page[EARLY_BOOTSTRAP_KEY];
  }
}

test("the page's early read is taken without asking the host, once", async () => {
  await withPage(Promise.resolve(answer(200)), () => answer(200), async (asked) => {
    expect((await fetchBootstrap()).serverId).toBe("srv_1");
    expect(asked()).toBe(0);
    expect((globalThis as Page)[EARLY_BOOTSTRAP_KEY]).toBeUndefined();
    // A later read (nothing is pending any more) asks the host.
    expect((await fetchBootstrap()).me.id).toBe("sam");
    expect(asked()).toBe(1);
  });
});

test("a refused, invalid or failed early read is asked again, and the second answer decides", async () => {
  for (const early of [Promise.resolve(answer(403)), Promise.resolve(answer(200, { serverId: "" })), Promise.reject(new Error("offline"))]) {
    await withPage(early, () => answer(200), async (asked) => {
      expect((await fetchBootstrap()).serverId).toBe("srv_1");
      expect(asked()).toBe(1);
    });
  }
  await withPage(Promise.resolve(answer(200)), () => answer(401), async (asked) => {
    // The early read is good: its answer is the one used.
    expect((await fetchBootstrap()).serverId).toBe("srv_1");
    expect(asked()).toBe(0);
  });
  await withPage(Promise.reject(new Error("offline")), () => answer(401), async () => {
    await expect(fetchBootstrap()).rejects.toThrow("HTTP 401");
  });
});

test("an explicit fetch or url never takes the page's read", async () => {
  await withPage(Promise.resolve(answer(200)), () => answer(200), async (asked) => {
    await fetchBootstrap({ fetch: (async () => answer(200)) as unknown as typeof fetch });
    await fetchBootstrap({ url: "/elsewhere.json" });
    expect(asked()).toBe(1);
    expect((globalThis as Page)[EARLY_BOOTSTRAP_KEY]).toBeDefined();
  });
});
