import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startOpenCode } from "../../test-utils/opencode";
import { startFakeModel } from "../../test-utils/opencode-model";
import { waitFor } from "../../test-utils/bun";
import { requests as nativeRequests } from "../../test-utils/fixtures";

test.each([
  ["delegation/admission", "target"],
  ["archive/session", "target"],
  ["delegation/admission", "descendant"],
  ["archive/session", "descendant"],
] as const)(
  "a held %s lock on the %s does not block automatic cleanup of an independent child",
  async (lock, scope) => {
    const plugin = await mkdtemp(join(tmpdir(), "cleanup-admission-probe-"));
    await Bun.write(
      join(plugin, "server.mjs"),
      `import nativePlugin, {setup} from ${JSON.stringify(join(import.meta.dir, "../index.ts"))};
import {sweep} from ${JSON.stringify(join(import.meta.dir, "cleanup.ts"))};
import {locked} from ${JSON.stringify(join(import.meta.dir, "../runtime/locks.ts"))};
import {ownService} from ${JSON.stringify(join(import.meta.dir, "service.ts"))};
export default {...nativePlugin, async setup(ctx){
  ctx={...ctx,options:{...ctx.options,autoArchiveAfterMs:600000}};
  const client=await ownService();
  const get=client.session.get;
  const labels=new Map();
  const trace=[];
  client.session.get=async(input,...rest)=>{
    if(labels.has(input.sessionID))trace.push("read:"+labels.get(input.sessionID));
    return get(input,...rest);
  };
  let release;
  let running;
  let finished=false;
  let failed=false;
  const abort=new AbortController();
  const dispose=await setup(ctx,{rpc:[{
    methods:{
      "test.cleanup.seed":{input:{type:"object",additionalProperties:true},output:{}},
      "test.cleanup.hold":{input:{type:"object",additionalProperties:true},output:{}},
      "test.cleanup.sweep":{input:{type:"null"},output:{}},
      "test.cleanup.state":{input:{type:"null"},output:{}},
      "test.cleanup.release":{input:{type:"null"},output:{}}
    },
    handlers:{
      async "test.cleanup.seed"(input){
        for(const [label,child]of Object.entries(input.children)){
          const {sessionID,parentID}=child;
          labels.set(sessionID,label);
          const edge={version:1,parentSessionID:parentID,
            messageID:"fixture",callID:label,sessionID,operationID:label,inputDigest:label,
            inputID:label,logicalDepth:1,
            permanent:false,group:null,kind:"native",createdAt:label==="held"?1:2};
          await ctx.storage.set("delegation/edge/"+label,edge);
        }
        return {};
      },
      async "test.cleanup.hold"(input){
        const entered=Promise.withResolvers();
        const done=Promise.withResolvers();
        const held=locked(input.lock+"/"+input.sessionID,async()=>{entered.resolve();await done.promise;});
        await Promise.race([entered.promise,held]);
        release=async()=>{done.resolve();await held;};
        trace.push("lock:held");return {};
      },
      async "test.cleanup.sweep"(){finished=false;running=sweep({...ctx,options:{...ctx.options,autoArchiveAfterMs:0}},0,abort.signal).catch(()=>{failed=true;}).finally(()=>{finished=true;});return {};},
      async "test.cleanup.state"(){return {trace,finished,failed};},
      async "test.cleanup.release"(){await release?.();await running;return {};}
    }
  }]});
  return async()=>{abort.abort();await release?.();await running;client.session.get=get;await dispose?.();};
}};`,
    );
    const model = startFakeModel({
      turns: [{ text: "First finished" }, { text: "Second finished" }, { text: "Third finished" }],
    });
    let service: Awaited<ReturnType<typeof startOpenCode>> | undefined;
    try {
      service = await startOpenCode({ plugins: [plugin], config: model.config });
      const api = nativeRequests(service);
      await api.json("/api/info");
      const location = { directory: service.directory };
      const parent = await service.client.session.create({ location });
      const held = await service.client.session.create({ location, parentID: parent.id });
      const independent = await service.client.session.create({ location, parentID: parent.id });
      const descendant =
        scope === "descendant"
          ? await service.client.session.create({ location, parentID: held.id })
          : undefined;
      for (const child of [held, independent, ...(descendant ? [descendant] : [])]) {
        await service.client.session.prompt({ sessionID: child.id, text: "Finish once" });
        await service.client.experimental.session.wait({ sessionID: child.id });
      }
      const call = (method: string, input: unknown = null) =>
        api.rpc(service!.directory, method, input);
      await call("test.cleanup.seed", {
        children: {
          held: { sessionID: held.id, parentID: parent.id },
          independent: { sessionID: independent.id, parentID: parent.id },
          ...(descendant ? { descendant: { sessionID: descendant.id, parentID: held.id } } : {}),
        },
      });
      await call("test.cleanup.hold", { lock, sessionID: (descendant ?? held).id });
      await call("test.cleanup.sweep");
      try {
        await waitFor(
          async () => {
            expect(
              (await service!.client.session.get({ sessionID: independent.id })).time.archived,
            ).toBeNumber();
            // Candidate order can vary; finish the whole pass before releasing the held lock.
            expect(await call("test.cleanup.state")).toMatchObject({
              trace: expect.arrayContaining(["lock:held", "read:independent"]),
              finished: true,
              failed: false,
            });
          },
          { timeout: 5000 },
        );
        expect(
          (await service.client.session.get({ sessionID: held.id })).time.archived,
        ).toBeUndefined();
        if (descendant)
          expect(
            (await service.client.session.get({ sessionID: descendant.id })).time.archived,
          ).toBeUndefined();
      } finally {
        await call("test.cleanup.release");
      }
      await call("test.cleanup.sweep");
      await call("test.cleanup.release");
      expect((await service.client.session.get({ sessionID: held.id })).time.archived).toBeNumber();
      if (descendant)
        expect(
          (await service.client.session.get({ sessionID: descendant.id })).time.archived,
        ).toBeNumber();
    } finally {
      await service?.stop();
      await model.stop();
      await rm(plugin, { recursive: true, force: true });
    }
  },
  30_000,
);
