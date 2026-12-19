import { expect, spyOn, test } from "bun:test";
import { TESTED_OPENCODE_VERSION } from "../opencode-version.js";
import { memoryContext } from "../runtime/fixtures/storage.js";
import type { Context } from "@opencode/plugin/promise/plugin";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { object } from "./values";
import { startCleanup, sweep } from "./cleanup";
import { runtime } from "./runtime";
import { waitFor } from "../../test-utils/bun";
import { edges } from "./state";
import { startOpenCode, registerService } from "../../test-utils/opencode";
import { requests as nativeRequests } from "../../test-utils/fixtures";
import { faultProxy } from "./fixture-proxy";
import { fakeOwnService } from "./fixture-own-service";
import { testEdge } from "./fixture-state";
import { startFakeModel } from "../../test-utils/opencode-model";
import { captureDiagnostics, captureProblems } from "../runtime/fixtures/problems";
import { reportProblem } from "../runtime/problems";

const sweepRetryKey = "delegation/cleanup-sweep-retry";
const sweepFailureCode = "automatic_archive_sweep_failed";

async function startCleanupAs(ctx: Context, ...args: string[]) {
  const argv = process.argv;
  process.argv = [...argv.slice(0, 2), ...args];
  try {
    await startCleanup(ctx);
  } finally {
    process.argv = argv;
  }
}

async function fixture(info?: () => Response) {
  const requests: string[] = [];
  const storage = new Map<string, unknown>();
  const child = { id: "child", outcome: "failed", time: {} };
  let present = false;
  let race = false;
  let failure = false;
  let catalogFailure: "first" | "later" | undefined;
  let jobs: "none" | "running" | "failing" = "none";
  let scans = 0;
  let holdCatalog = false;
  const service = await fakeOwnService((request) => {
    const url = new URL(request.url);
    requests.push(url.pathname + url.search);
    if (url.pathname === "/api/session/active") return Response.json({ data: {} });
    if (url.pathname === "/api/experimental/job") {
      if (jobs === "failing")
        return Response.json({ _tag: "ServiceUnavailableError" }, { status: 503 });
      return Response.json({
        data:
          jobs === "running"
            ? [
                {
                  kind: "shell",
                  id: "job",
                  sessionID: child.id,
                  status: "running",
                  time: { started: 1 },
                },
              ]
            : [],
      });
    }
    if (url.pathname === "/api/session") {
      if (holdCatalog)
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode("{"));
            },
          }),
          { headers: { "content-type": "application/json" } },
        );
      // A matching child is on the second page. The first page is not deletion proof.
      const next = url.searchParams.has("cursor");
      if (catalogFailure === "first" || (catalogFailure === "later" && next))
        return Response.json(
          { _tag: "ServiceUnavailableError", message: "private-catalog-error" },
          { status: 503 },
        );
      return Response.json({
        data: next && present ? [child] : [],
        cursor: { next: next ? null : "second" },
      });
    }
    if (url.pathname === "/api/session/child") {
      if (failure) return Response.json({ _tag: "ServiceUnavailableError" }, { status: 503 });
      if (race) present = false;
      return present
        ? Response.json({ data: child })
        : Response.json({ _tag: "SessionNotFoundError" }, { status: 404 });
    }
    throw new Error(`Unexpected cleanup request ${url.pathname}`);
  }, info);
  storage.set(
    "delegation/edge/operation",
    testEdge({
      sessionID: child.id,
      kind: "native",
    }),
  );
  const base = memoryContext(storage);
  const problems = captureProblems();
  const diagnostics = captureDiagnostics();
  const context = () => ({
    ...base,
    options: { autoArchiveAfterMs: 100 },
    storage: {
      ...base.storage,
      scan: async (options: { prefix: string }) => {
        if (options.prefix === "delegation/edge/") scans++;
        return base.storage.scan(options);
      },
    },
  });
  return {
    requests,
    context,
    storage,
    problems: () => [...problems()],
    diagnostics: () => [...diagnostics()],
    get scans() {
      return scans;
    },
    set jobs(value: "none" | "running" | "failing") {
      jobs = value;
    },
    set holdCatalog(value: boolean) {
      holdCatalog = value;
    },
    set catalogFailure(value: "first" | "later" | undefined) {
      catalogFailure = value;
    },
    set present(value: boolean) {
      present = value;
    },
    set race(value: boolean) {
      race = value;
    },
    set failure(value: boolean) {
      failure = value;
    },
    close: () => service.close(),
  };
}

test("cleanup reconciles deleted historical children from the full catalog across reloads without GET 404s", async () => {
  const api = await fixture();
  try {
    const ctx = api.context();
    await sweep(ctx, 0, AbortSignal.timeout(1000));
    await sweep(api.context(), 0, AbortSignal.timeout(1000));
    expect(api.requests.filter((path) => path === "/api/session/child")).toHaveLength(0);
    expect(await edges(ctx)).toHaveLength(1);
    api.present = true;
    await sweep(ctx, 0, AbortSignal.timeout(1000));
    expect(api.requests.filter((path) => path === "/api/session/child")).toHaveLength(1);
  } finally {
    await api.close();
  }
});

test("a catalog failure that recovers on the first retry leaves diagnostics but no retained problem", async () => {
  const api = await fixture();
  let now = Date.now();
  const time = spyOn(Date, "now").mockImplementation(() => now);
  try {
    const ctx = api.context();
    api.present = true;
    api.catalogFailure = "first";
    await sweep(ctx, 0, AbortSignal.timeout(1000));
    expect(api.storage.get(sweepRetryKey)).toMatchObject({ attempts: 1, after: now + 60_000 });

    api.catalogFailure = undefined;
    now += 59_999;
    await sweep(api.context(), 0, AbortSignal.timeout(1000));
    expect(api.requests.filter((path) => path.startsWith("/api/session?"))).toHaveLength(1);
    now += 1;
    await sweep(api.context(), 0, AbortSignal.timeout(1000));
    expect(api.requests.filter((path) => path === "/api/session/child")).toHaveLength(1);
    expect(api.storage.get(sweepRetryKey)).toBeUndefined();
    expect(api.diagnostics()).toMatchObject([
      { code: sweepFailureCode, state: "failed", stage: "catalog", attempts: 1 },
      { code: sweepFailureCode, state: "recovered", stage: "catalog", attempts: 1 },
    ]);
    expect(api.problems()).toEqual([]);
  } finally {
    time.mockRestore();
    await api.close();
  }
});

const privateServiceDetail = "https://example.invalid/private?token=SENTINEL_SERVICE";
for (const { name, info, reason } of [
  {
    name: "unavailable discovery probe",
    info: () => Response.json({ message: privateServiceDetail }, { status: 503 }),
    reason: "service_unavailable",
  },
  {
    name: "invalid version",
    info: () => Response.json({ pid: process.pid, version: privateServiceDetail }),
    reason: "service_version_unsupported",
  },
  {
    name: "version below the minimum",
    info: () => Response.json({ pid: process.pid, version: "2.3.1" }),
    reason: "service_version_unsupported",
  },
]) {
  test(`a persistent ${name} stores one safe problem on retry and an INFO recovery`, async () => {
    let healthy = true;
    const api = await fixture(() =>
      healthy ? Response.json({ pid: process.pid, version: TESTED_OPENCODE_VERSION }) : info(),
    );
    let now = Date.now();
    const time = spyOn(Date, "now").mockImplementation(() => now);
    try {
      const ctx = api.context();
      api.requests.length = 0;
      healthy = false;
      await sweep(ctx, 0, AbortSignal.timeout(1000));
      expect(api.problems()).toEqual([]);
      now += 60_000;
      await sweep(api.context(), 0, AbortSignal.timeout(1000));
      const problems = api.problems();
      expect(problems).toEqual([
        expect.objectContaining({
          code: sweepFailureCode,
          message: `Automatic archive prerequisite unavailable; pass skipped (stage=service, reason=${reason}).`,
        }),
      ]);
      now += 120_000;
      await sweep(api.context(), 0, AbortSignal.timeout(1000));
      expect(api.requests).toEqual([]);

      healthy = true;
      api.present = true;
      now += 240_000;
      await sweep(api.context(), 0, AbortSignal.timeout(1000));
      expect(api.requests).toContain("/api/session/child");
      expect(api.problems()).toEqual(problems);
      const diagnostics = api.diagnostics();
      expect(diagnostics).toMatchObject([
        { code: sweepFailureCode, state: "failed", stage: "service", reason, attempts: 1 },
        { code: sweepFailureCode, state: "recovered", stage: "service", reason, attempts: 3 },
      ]);
      const retained = JSON.stringify([problems, diagnostics]);
      expect(retained).not.toContain("SENTINEL_SERVICE");
      expect(retained).not.toContain("example.invalid");
    } finally {
      time.mockRestore();
      await api.close();
    }
  });
}

test.each(["discovery", "recheck"] as const)(
  "a foreign PID at %s leaves cleanup quiet",
  async (stage) => {
    let healthy = stage === "recheck";
    const api = await fixture(() =>
      Response.json({
        pid: healthy ? process.pid : process.pid + 1,
        version: TESTED_OPENCODE_VERSION,
      }),
    );
    let now = Date.now();
    const time = spyOn(Date, "now").mockImplementation(() => now);
    try {
      const ctx = api.context();
      if (healthy) await sweep(ctx, 0, AbortSignal.timeout(1000));
      api.requests.length = 0;
      healthy = false;
      await sweep(ctx, 0, AbortSignal.timeout(1000));
      now += 60_000;
      await sweep(ctx, 0, AbortSignal.timeout(1000));
      expect(api.requests).toEqual([]);
      expect({
        retry: api.storage.get(sweepRetryKey),
        diagnostics: api.diagnostics(),
        problems: api.problems(),
      }).toEqual({ retry: undefined, diagnostics: [], problems: [] });
      healthy = true;
      api.present = true;
      await sweep(ctx, 0, AbortSignal.timeout(1000));
      expect(api.requests).toContain("/api/session/child");
    } finally {
      time.mockRestore();
      await api.close();
    }
  },
);

test.each(["acp"])("cleanup does not start in a %s child", async (command) => {
  const api = await fixture();
  const parent = runtime.owner;
  const owner = parent.child();
  runtime.owner = owner;
  try {
    await startCleanupAs(api.context(), ...command.split(" "));
    expect(api.storage.has("delegation/host-id")).toBe(false);
  } finally {
    await owner.close();
    runtime.owner = parent;
    runtime.cleanup.delete(String(api.storage.get("delegation/host-id")));
    await api.close();
  }
});

test("a retry record from before sweep grace does not store the same incident again", async () => {
  const api = await fixture();
  try {
    const ctx = api.context();
    api.catalogFailure = "first";
    const existing = reportProblem({
      code: sweepFailureCode,
      message:
        "Automatic archive prerequisite unavailable; pass skipped (stage=catalog, reason=ServiceUnavailableError).",
    });
    api.storage.set(sweepRetryKey, {
      attempts: 1,
      failures: 1,
      after: 0,
      stage: "catalog",
      reason: "ServiceUnavailableError",
    });
    await sweep(ctx, 0, AbortSignal.timeout(1000));
    expect(api.storage.get(sweepRetryKey)).toMatchObject({ failures: 2 });
    expect(api.problems()).toEqual([existing]);
  } finally {
    await api.close();
  }
});

test("cleanup coordinator retains and paces a later-page catalog failure, then resumes inspection", async () => {
  const api = await fixture();
  const parent = runtime.owner;
  const owner = parent.child();
  runtime.owner = owner;
  try {
    api.present = true;
    api.catalogFailure = "later";
    await startCleanupAs(api.context(), "serve", "--service");
    await waitFor(() => expect(api.scans).toBeGreaterThanOrEqual(3));
    expect(api.requests.filter((path) => path.startsWith("/api/session?"))).toHaveLength(2);
    expect(api.requests.filter((path) => path === "/api/session/child")).toHaveLength(0);
    expect(api.problems()).toEqual([]);
    const key = sweepRetryKey;
    const retry = object(api.storage.get(key));
    expect(retry).toMatchObject({ attempts: 1, stage: "catalog" });
    api.storage.set(key, { ...retry, after: 0 });
    await waitFor(() => expect(api.storage.get(key)).toMatchObject({ attempts: 2 }));
    await waitFor(async () =>
      expect(api.problems()).toEqual([
        expect.objectContaining({
          code: sweepFailureCode,
          message: expect.stringContaining("stage=catalog, reason=ServiceUnavailableError"),
        }),
      ]),
    );
    api.catalogFailure = undefined;
    api.storage.set(key, { ...object(api.storage.get(key)), after: 0 });
    await waitFor(() =>
      expect(api.requests.filter((path) => path === "/api/session/child").length).toBeGreaterThan(
        0,
      ),
    );
    expect(api.storage.get(key)).toBeUndefined();
    expect(await edges(api.context())).toHaveLength(1);
    expect(JSON.stringify(api.problems())).not.toContain("private-catalog-error");
  } finally {
    await owner.close();
    runtime.owner = parent;
    runtime.cleanup.delete(String(api.storage.get("delegation/host-id")));
    await api.close();
  }
});

test("a deletion racing cleanup settles without problems or subsequent dead-child GETs", async () => {
  const api = await fixture();
  try {
    api.present = true;
    api.race = true;
    await sweep(api.context(), 0, AbortSignal.timeout(1000));
    await sweep(api.context(), 0, AbortSignal.timeout(1000));
    expect(api.requests.filter((path) => path === "/api/session/child")).toHaveLength(1);
    expect(api.problems()).toEqual([]);
  } finally {
    await api.close();
  }
});

test("cancelling an in-flight catalog prerequisite remains quiet and does not create retry state", async () => {
  const api = await fixture();
  const parent = runtime.owner;
  const owner = parent.child();
  runtime.owner = owner;
  try {
    api.present = true;
    api.holdCatalog = true;
    await startCleanupAs(api.context(), "serve", "--service");
    await waitFor(() =>
      expect(api.requests.some((path) => path.startsWith("/api/session?"))).toBe(true),
    );
    await owner.close();
    expect(api.problems()).toEqual([]);
    expect(api.diagnostics()).toEqual([]);
    expect(api.storage.get("delegation/cleanup-sweep-retry")).toBeUndefined();
    expect(await edges(api.context())).toHaveLength(1);
  } finally {
    await owner.close();
    runtime.owner = parent;
    runtime.cleanup.delete(String(api.storage.get("delegation/host-id")));
    await api.close();
  }
});

test("transient cleanup failures are paced durably instead of retried on every sweep", async () => {
  const api = await fixture();
  try {
    api.present = true;
    api.failure = true;
    await sweep(api.context(), 0, AbortSignal.timeout(1000));
    await sweep(api.context(), 0, AbortSignal.timeout(1000));
    expect(api.requests.filter((path) => path === "/api/session/child")).toHaveLength(1);
    expect(api.problems()).toMatchObject([{ code: "automatic_archive_unknown" }]);
  } finally {
    await api.close();
  }
});

test("cleanup bounds a failing operation to five attempts before its safety-net cadence and resets for a new delegation", async () => {
  const api = await fixture();
  try {
    api.present = true;
    api.failure = true;
    const key = "delegation/cleanup-retry/child";
    for (let attempt = 1; attempt <= 5; attempt++) {
      await sweep(api.context(), 0, AbortSignal.timeout(1000));
      const saved = object(api.storage.get(key));
      if (typeof saved.after !== "number") throw new Error("Expected retry time");
      expect(saved.attempts).toBe(attempt);
      if (attempt < 5) api.storage.set(key, { ...saved, after: 0 });
      else expect(saved.after - Date.now()).toBeGreaterThan(12 * 60 * 60_000 - 1000);
    }
    await sweep(api.context(), 0, AbortSignal.timeout(1000));
    expect(api.requests.filter((path) => path === "/api/session/child")).toHaveLength(5);
    const edge = object(api.storage.get("delegation/edge/operation"));
    api.storage.set("delegation/edge/operation", { ...edge, operationID: "new-operation" });
    await sweep(api.context(), 0, AbortSignal.timeout(1000));
    expect(api.requests.filter((path) => path === "/api/session/child")).toHaveLength(6);
    expect(api.storage.get(key)).toMatchObject({ attempts: 1, operationID: "new-operation" });
  } finally {
    await api.close();
  }
});

test.each([
  { flag: "--stdio", owns: false },
  { flag: "--stdio=false", owns: true },
])(
  "native serve $flag gates archive sweeps",
  async ({ flag, owns }) => {
    const plugin = await mkdtemp(join(tmpdir(), "service-owner-probe-"));
    try {
      await Bun.write(
        join(plugin, "server.mjs"),
        `
import {startCleanup} from ${JSON.stringify(join(import.meta.dir, "cleanup.ts"))};
const id = "service-owner-probe";
export default {id, async setup(ctx) {
  let sweeps = 0;
  const storage = {...ctx.storage, async scan(input) {
    if (input.prefix === "delegation/edge/") sweeps++;
    return ctx.storage.scan(input);
  }};
  await startCleanup({...ctx, storage, options: {...ctx.options, autoArchiveAfterMs: 100}});
  const registration = await ctx.rpc.register({id, events: {}, methods: {
    state: {input: {type: "null"}, output: {}}
  }}, {async state() {
    return {sweeps, ownerID: (await ctx.storage.get("delegation/host-id")) ?? null};
  }});
  return () => registration.dispose();
}};`,
      );
      const service = await startOpenCode({
        plugins: [plugin],
        plain: owns ? { args: [flag] } : undefined,
      });
      try {
        expect((await service.client.server.info()).pid).toBe(service.pid);
        const state = async () => {
          const { output } = await service.client.rpc.call({
            rpcID: "service-owner-probe",
            method: "state",
            input: null,
            location: { directory: service.directory },
          });
          const probe = object(output);
          if (typeof probe.sweeps !== "number") throw new Error("Expected sweep count");
          return { ...probe, ownerID: probe.ownerID, sweeps: probe.sweeps };
        };
        if (owns) {
          expect((await state()).ownerID).toBeString();
          await waitFor(
            async () => {
              const { sweeps } = await state();
              expect(sweeps).toBeGreaterThan(0);
            },
            { timeout: 5_000 },
          );
        } else {
          expect(await state()).toEqual({ ownerID: null, sweeps: 0 });
        }
      } finally {
        await service.stop();
      }
    } finally {
      await rm(plugin, { recursive: true, force: true });
    }
  },
  30_000,
);

test("real native catalog keeps child rows eligible but excludes deletion across plugin reload without losing receipts", async () => {
  const plugin = await mkdtemp(join(tmpdir(), "cleanup-probe-"));
  await Bun.write(
    join(plugin, "server.mjs"),
    `
import {sweep} from ${JSON.stringify(join(import.meta.dir, "cleanup.ts"))};
import {edges} from ${JSON.stringify(join(import.meta.dir, "state.ts"))};
export default {id:"cleanup-probe",async setup(ctx){
 const registration=await ctx.rpc.register({id:"cleanup-probe",events:{},methods:{seed:{input:{type:"string"},output:{}},sweep:{input:{type:"null"},output:{}}}}, {
  async seed(sessionID){const edge=Object.fromEntries(["parentSessionID","messageID","callID","operationID","inputDigest","inputID"].map(key=>[key,"fixture"]));await ctx.storage.set("delegation/edge/fixture",{...edge,version:1,sessionID,logicalDepth:1,group:null,kind:"native",createdAt:1});return {};},
  async sweep(_, {signal}){await sweep(ctx,0,signal);return {edges:(await edges(ctx)).length};}
 });return ()=>registration.dispose();
}};`,
  );
  let service: Awaited<ReturnType<typeof startOpenCode>> | undefined;
  let proxy: ReturnType<typeof faultProxy> | undefined;
  const observed: string[] = [];
  try {
    service = await startOpenCode({ plugins: [plugin] });
    const api = nativeRequests(service);
    await api.json("/api/info"); // Publish the fixture's private service registration first.
    proxy = faultProxy(service, {
      beforeForward: async (path) => {
        observed.push(path);
      },
    });
    await registerService(service, { url: proxy.url, version: TESTED_OPENCODE_VERSION });
    const location = { directory: service.directory };
    const child = await service.client.session.create({
      location,
      parentID: (await service.client.session.create({ location })).id,
    });
    const call = (method: string, input: string | null) =>
      service!.client.rpc.call({ rpcID: "cleanup-probe", method, input, location });
    // The RPC client waits for this plugin's inventory entry before sending seed.
    await call("seed", child.id);
    expect((await service.client.plugin.list({ location })).data).toContainEqual(
      expect.objectContaining({ id: "cleanup-probe", state: { status: "active" } }),
    );
    expect(
      (await service.client.session.list({ archived: false })).data.map((session) => session.id),
    ).toContain(child.id);
    expect((await call("sweep", null)).output).toMatchObject({ edges: 1 });
    expect(observed.filter((path) => path === `/api/session/${child.id}`)).toHaveLength(1);
    await service.client.session.remove({ sessionID: child.id });
    await call("sweep", null);
    await api.json("/api/location/reload", service.directory, undefined, "POST");
    expect((await call("sweep", null)).output).toMatchObject({ edges: 1 });
    expect(observed.filter((path) => path === `/api/session/${child.id}`)).toHaveLength(1);
  } finally {
    await service?.stop();
    await proxy?.close();
    await rm(plugin, { recursive: true, force: true });
  }
}, 30_000);

test("catalog recovery lets the real coordinator archive an eligible existing child", async () => {
  const plugin = await mkdtemp(join(tmpdir(), "cleanup-recovery-probe-"));
  await Bun.write(
    join(plugin, "server.mjs"),
    `
import nativePlugin, {setup} from ${JSON.stringify(join(import.meta.dir, "../index.ts"))};
let scans=0;
// The one fault of this case: the coordinator's global catalog read answers 503 until switched off. It
// is injected in the process, not through a proxy: a proxy has to be registered as the service, and
// OpenCode stops a serve --service whose registration another writer changed, about 5 s later.
const fault=(globalThis[Symbol.for("cleanup-test.fault")]??={failing:true,failures:0,hooked:false});
if(!fault.hooked){
 fault.hooked=true;
 const realFetch=globalThis.fetch;
 globalThis.fetch=async(input,init)=>{
  const url=new URL(typeof input==="string"?input:input instanceof URL?input.href:input.url);
  // The coordinator's global read, not the terminal migration's scoped scan.
  if(fault.failing&&url.pathname==="/api/session"&&url.searchParams.get("archived")==="false"&&!url.searchParams.has("directory")&&!url.searchParams.has("parentID")){
   fault.failures++;
   return Response.json({_tag:"ServiceUnavailableError",message:"SENTINEL_CATALOG_PAYLOAD"},{status:503});
  }
  return realFetch(input,init);
 };
}
export default {...nativePlugin, setup(ctx){
 const storage=ctx.storage;
 return setup({...ctx,options:{...ctx.options,autoArchiveAfterMs:100},storage:{...storage,scan:async(input)=>{if(input.prefix==="delegation/edge/")scans++;return storage.scan(input);}}},{rpc:[{
  methods:{"test.cleanup.seed":{input:{type:"string"},output:{}},"test.cleanup.state":{input:{type:"null"},output:{}},"test.cleanup.retry":{input:{type:"null"},output:{}},"test.cleanup.fault":{input:{type:"boolean"},output:{}}},
  handlers:{
   async "test.cleanup.seed"(sessionID){const edge=Object.fromEntries(["parentSessionID","messageID","callID","operationID","inputDigest","inputID"].map(key=>[key,"fixture"]));await storage.set("delegation/edge/fixture",{...edge,version:1,sessionID,logicalDepth:1,group:null,kind:"native",createdAt:1});return {};},
   async "test.cleanup.state"(){return {scans,failures:fault.failures,retry:(await storage.get("delegation/cleanup-sweep-retry"))??null,problems:globalThis[Symbol.for("opencode-improved.problems.v2")]??[],diagnostics:globalThis[Symbol.for("opencode-improved.diagnostics.v2")]??[]};},
   async "test.cleanup.fault"(on){fault.failing=on;return {};},
   async "test.cleanup.retry"(){const row=await storage.get("delegation/cleanup-sweep-retry");await storage.set("delegation/cleanup-sweep-retry",{...row,after:0});return {};}
  }
 }]});
}};`,
  );
  const model = startFakeModel({ turns: [{ text: "Eligible child finished" }] });
  let service: Awaited<ReturnType<typeof startOpenCode>> | undefined;
  try {
    service = await startOpenCode({ managed: true, plugins: [plugin], config: model.config });
    const api = nativeRequests(service);
    await api.json("/api/info");
    const location = { directory: service.directory };
    const child = await service.client.session.create({ location });
    await service.client.session.prompt({ sessionID: child.id, text: "Finish once" });
    await service.client.experimental.session.wait({ sessionID: child.id });
    await api.rpc(service.directory, "test.cleanup.seed", child.id);
    const state = async () => {
      const result = object(await api.rpc(location.directory, "test.cleanup.state", null));
      if (typeof result.scans !== "number" || !Array.isArray(result.problems))
        throw new Error("Expected cleanup state");
      return {
        scans: result.scans,
        failures: result.failures,
        diagnostics: result.diagnostics,
        retry: result.retry == null ? result.retry : object(result.retry),
        problems: result.problems.map(object),
      };
    };
    await waitFor(async () => expect((await state()).retry?.attempts).toBe(1));
    const before = await state();
    await waitFor(async () =>
      expect((await state()).scans).toBeGreaterThanOrEqual(before.scans + 3),
    );
    expect((await state()).failures).toBe(1);
    expect((await state()).problems.filter((problem) => problem.code === sweepFailureCode)).toEqual(
      [],
    );
    expect(
      (await service.client.session.get({ sessionID: child.id })).time.archived,
    ).toBeUndefined();
    await api.rpc(service.directory, "test.cleanup.retry", null);
    await waitFor(async () => {
      const current = await state();
      expect(current.retry?.attempts).toBe(2);
      expect(current.problems.filter((problem) => problem.code === sweepFailureCode)).toHaveLength(
        1,
      );
    });
    await api.rpc(service.directory, "test.cleanup.fault", false);
    await api.rpc(service.directory, "test.cleanup.retry", null);
    await waitFor(
      async () =>
        expect(
          (await service!.client.session.get({ sessionID: child.id })).time.archived,
        ).toBeNumber(),
      { timeout: 20_000 },
    );
    expect((await state()).retry).toBeNull();
    expect((await state()).diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: sweepFailureCode,
          state: "recovered",
          attempts: 2,
        }),
      ]),
    );
  } finally {
    await service?.stop();
    await model.stop();
    await rm(plugin, { recursive: true, force: true });
  }
}, 40_000);

test("an unreadable job list skips the cleanup pass and paces it like any prerequisite", async () => {
  const api = await fixture();
  try {
    api.present = true;
    api.jobs = "failing";
    await sweep(api.context(), 0, AbortSignal.timeout(1000));
    expect(api.requests.filter((path) => path === "/api/session/child")).toHaveLength(0);
    expect(api.storage.get("delegation/cleanup-sweep-retry")).toMatchObject({
      attempts: 1,
      stage: "active",
      reason: "JobsUnreadableError",
    });
    expect(api.problems()).toEqual([]);
    expect(api.diagnostics()).toMatchObject([
      {
        code: sweepFailureCode,
        state: "failed",
        stage: "active",
        reason: "JobsUnreadableError",
      },
    ]);
  } finally {
    await api.close();
  }
});
