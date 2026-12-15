// Batched publishing of folder identities and usage limits (0.9.1): N reads resolving in one
// burst publish once, not once per result. Before the batching, each resolution cloned the whole
// host map and set the signal (300 folders: 300 sets, 44,850 copied entries, and a dependent
// recomputation per set). The probe below is a computed reading every identity: it re-evaluates
// once per publish it can observe, so its evaluation count is the publish count (plus the first
// read). Timings are logged, not asserted: they ride on the host's load.
import { readyFixtureCore, sleep, testSession, until } from "../fixtures/test-helpers";
import { describe, expect, test } from "nsh/test";
import { fixtureTransport } from "../fixtures";
import { computed } from "nsh";

const POOL_REFUSAL = { type: "provider.unknown", message: "cc-proxy: all accounts are spent; retry in 60 seconds" };

/** Answers `location.get` for `/bench/<n>` folders the fixture does not know. */
function benchFolders(core: Parameters<typeof fixtureTransport>[0]) {
  const fake = fixtureTransport(core);
  return fake.addRoute((call) => {
    if (call.method !== "GET" || call.path !== "/api/location") return undefined;
    const directory = call.query?.["location[directory]"];
    if (typeof directory !== "string" || !directory.startsWith("/bench/")) return undefined;
    return {
      status: 200,
      headers: { "content-type": "application/json" },
      body: { encoding: "json", data: { directory, project: { id: `prj${directory}`, directory, canonical: directory } } },
    };
  });
}

/**
 * Reads every folder identity in a computed (triggering the reads, as the sidebar does) and
 * re-reads it each microtask until all answered. Returns the evaluations and the settle time.
 */
async function settleFolders(host: Awaited<ReturnType<typeof readyFixtureCore>>["host"], dirs: readonly string[]) {
  let evaluations = 0;
  const missing = computed(() => {
    evaluations++;
    return dirs.filter((dir) => host.folderIdentity(dir) === undefined);
  });
  const started = Date.now();
  missing();
  while (missing().length) {
    if (Date.now() - started > 15_000) throw new Error(`folders did not settle: ${missing().length} missing`);
    await Promise.resolve();
  }
  return { evaluations, elapsedMs: Date.now() - started };
}

describe("folder publish batching", () => {
  test("30 and 300 folder answers in one burst publish once each (bench)", async () => {
    const { core, host } = await readyFixtureCore({ offlineHost: false });
    benchFolders(core);
    const settled: { count: number; evaluations: number; dirs: string[] }[] = [];
    for (const count of [30, 300]) {
      const dirs = Array.from({ length: count }, (_, index) => `/bench/n${count}/f${index}`);
      const { evaluations, elapsedMs } = await settleFolders(host, dirs);
      // The first read triggers the reads; a single batched publish re-evaluates once more.
      console.log(`BENCH folders n=${count} elapsedMs=${elapsedMs} evaluations=${evaluations} publishes=${evaluations - 1}`);
      settled.push({ count, evaluations, dirs });
    }
    for (const { count, evaluations, dirs } of settled) {
      expect(evaluations).toBeLessThanOrEqual(3);
      for (const dir of dirs) expect(host.folderIdentity(dir)).toEqual({ directory: dir, projectID: `prj${dir}` });
    }
    core.dispose();
  });

  test("a refresh that answers the same identities publishes nothing", async () => {
    const { core, host } = await readyFixtureCore({ offlineHost: false });
    const fake = fixtureTransport(core);
    benchFolders(core);
    const dirs = ["/bench/refresh/a", "/bench/refresh/b", "/bench/refresh/c"];
    await settleFolders(host, dirs);
    let evaluations = 0;
    const answered = computed(() => {
      evaluations++;
      return dirs.filter((dir) => host.folderIdentity(dir) !== undefined).length;
    });
    answered();
    const before = evaluations;
    // A reset re-reads every known folder; unchanged answers skip the publish.
    fake.frame({ type: "reset", reason: "reconnect" });
    await sleep(50);
    answered();
    expect(evaluations).toBe(before);
    core.dispose();
  });
});

describe("usage limit publish batching", () => {
  test("30 failed sessions' limits in one burst publish once", async () => {
    const { core, host } = await readyFixtureCore({ offlineHost: false });
    const fake = fixtureTransport(core);
    let reads = 0;
    fake.addRoute((call) => {
      if (call.method !== "GET" || !/^\/api\/session\/[^/]+\/message$/.test(call.path)) return undefined;
      reads++;
      return {
        status: 200,
        headers: { "content-type": "application/json" },
        body: {
          encoding: "json",
          data: { data: [{ type: "idle", outcome: "failed", error: POOL_REFUSAL, time: { created: Date.now() } }], cursor: null, hasMore: false },
        },
      };
    });
    const ids = Array.from({ length: 30 }, (_, index) => `ses_bench_${index}`);
    for (const id of ids)
      host.rememberCreated(testSession(id, { outcome: "failed", time: { created: 1, updated: 2, busy: 100, idle: 200 } }));

    let evaluations = 0;
    const unknown = computed(() => {
      evaluations++;
      return ids.filter((id) => host.sessionUsageLimit(id) === undefined);
    });
    const started = Date.now();
    unknown();
    while (unknown().length) {
      if (Date.now() - started > 15_000) throw new Error(`usage limits did not settle: ${unknown().length} unknown`);
      await Promise.resolve();
    }
    console.log(`BENCH usage n=${ids.length} elapsedMs=${Date.now() - started} evaluations=${evaluations} publishes=${evaluations - 1} reads=${reads}`);
    expect(evaluations).toBeLessThanOrEqual(3);
    expect(reads).toBe(ids.length);
    for (const id of ids) expect(host.sessionUsageLimit(id)?.retryAt).toBeGreaterThan(0);
    core.dispose();
  });

  test("a reset during a usage read drops the stale answer (asked again after)", async () => {
    const { core, host } = await readyFixtureCore({ offlineHost: false });
    const fake = fixtureTransport(core);
    let reads = 0;
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    fake.addRoute(async (call) => {
      if (call.method !== "GET" || !/^\/api\/session\/[^/]+\/message$/.test(call.path)) return undefined;
      reads++;
      await gate;
      return {
        status: 200,
        headers: { "content-type": "application/json" },
        body: {
          encoding: "json",
          data: { data: [{ type: "idle", outcome: "failed", error: POOL_REFUSAL, time: { created: Date.now() } }], cursor: null, hasMore: false },
        },
      };
    });
    const id = "ses_bench_stale";
    host.rememberCreated(testSession(id, { outcome: "failed", time: { created: 1, updated: 2, busy: 100, idle: 200 } }));
    expect(host.sessionUsageLimit(id)).toBe(undefined);
    fake.frame({ type: "reset", reason: "reconnect" });
    release!();
    await sleep(50);
    // The stale answer never published, so this read asks again (and is answered now).
    await until(() => host.sessionUsageLimit(id) !== undefined, "the re-read limit");
    expect(reads).toBe(2);
    core.dispose();
  });
});