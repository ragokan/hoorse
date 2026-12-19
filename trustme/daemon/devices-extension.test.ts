import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLogger } from "../../packages/server/src/server/logger";
import { DEVICE_WS_PATH } from "./device-http";
import { Devices } from "./devices";
import { createTrustmeExtension } from "./extension";

const HOST = "https://trustme.example.test";

interface Output {
  devices?: { id: string; name: string; current: boolean }[];
  ok?: boolean;
}

async function signedInHousehold() {
  const root = await mkdtemp(join(tmpdir(), "trustme-devices-ext-"));
  const agent = (slug: string) => join(root, "agents", slug);
  for (const slug of ["garden", "notes"]) await mkdir(agent(slug), { recursive: true });
  await mkdir(join(root, "daemon"), { recursive: true });
  await writeFile(
    join(root, "daemon", "people.json"),
    JSON.stringify({
      access: { team: "household.cloudflareaccess.com", aud: ["aud"] },
      local: "alex",
      people: [
        { id: "alex", name: "Alex" },
        { id: "robin", name: "Robin" },
      ],
    }),
  );
  await writeFile(
    join(root, "daemon", "agents.json"),
    JSON.stringify({
      agents: {
        [agent("garden")]: { owner: "robin", sharedWith: [] },
        [agent("notes")]: { owner: "alex", sharedWith: [] },
      },
    }),
  );
  const disconnected: string[] = [];
  const extension = createTrustmeExtension({ root });
  const missing = {
    requestId: "",
    status: 404,
    headers: {},
    body: { encoding: "empty" as const },
    error: null,
  };
  await extension.start!({
    hoorseHome: join(root, "daemon"),
    serverId: "srv",
    daemonVersion: "0.0.0",
    e2eePublicKey: null,
    bridge: {
      async forward() {
        return { type: "opencode.call.response" as const, payload: missing };
      },
      publish() {},
      observeEvents() {
        return () => {};
      },
    },
    logger: createLogger({ level: "silent" }),
    disconnect: (principalId) => disconnected.push(principalId),
  });
  const rpc = async (principalId: string, method: string, input: unknown = {}) => {
    const reply: { status: number; body: { output?: Output; error?: string } } = JSON.parse(
      JSON.stringify(
        await extension.openCodeScope!(principalId)!.answer!({
          type: "opencode.call.request",
          requestId: "r",
          method: "POST",
          path: `/api/rpc/opencode-improved/${method}`,
          body: { input },
        }),
      ),
    );
    return reply;
  };
  return { root, agent, extension, rpc, disconnected };
}

test("a device token connects as its person on the device path only, until they sign it out", async () => {
  const h = await signedInHousehold();
  try {
    // Robin's phone signed in through Access, which issues its device token (Devices.issue, as device-access.ts does).
    const { token } = new Devices(h.root).issue("robin", {
      name: "Robin's phone",
      platform: "android",
    });

    // The device path admits the token and nothing else, on the tunnel host and on the tailnet address.
    expect(h.extension.e2eePaths).toContain(DEVICE_WS_PATH);
    for (const encryptedHost of [true, false])
      expect(
        await h.extension.identify!(new Request(HOST + DEVICE_WS_PATH), encryptedHost),
      ).toEqual({
        extensionOnly: true,
      });
    // The tunnel's own route still wants an Access identity.
    expect(await h.extension.identify!(new Request(HOST + "/ws/e2ee"), true)).toBeInstanceOf(
      Response,
    );
    const admitted = h.extension.admitPassword!(token);
    expect(admitted?.principalId).toMatch(/^device:/);
    expect(h.extension.admitPassword!("the daemon password")).toBeUndefined();

    // The device acts as Robin: Robin's agents, and it knows itself among Robin's devices.
    const device = admitted!.principalId;
    expect([...h.extension.openCodeScope!(device)!.visibleFolders!()]).toEqual([h.agent("garden")]);
    const listed = await h.rpc(device, "trustme.devices.list");
    expect(listed.body.output!.devices).toEqual([
      expect.objectContaining({ name: "Robin's phone", platform: "android", current: true }),
    ]);
    // Alex sees none of Robin's devices and can't sign them out.
    expect((await h.rpc("owner", "trustme.devices.list")).body.output!.devices).toEqual([]);
    const id = listed.body.output!.devices![0].id;
    expect(await h.rpc("owner", "trustme.devices.revoke", { id })).toEqual({
      status: 400,
      body: { error: "No such device" },
    });

    // Robin signs it out from the web: its token stops at once and its connections close.
    expect((await h.rpc("robin", "trustme.devices.revoke", { id })).body.output).toEqual({
      ok: true,
    });
    expect(h.extension.admitPassword!(token)).toBeUndefined();
    expect((await h.rpc(device, "trustme.agents.list")).status).toBe(403);
    expect(h.extension.openCodeScope!(device)!.visibleFolders!().size).toBe(0);
    await Bun.sleep(300);
    expect(h.disconnected).toEqual([device]);
  } finally {
    await h.extension.stop!();
    await rm(h.root, { recursive: true, force: true });
  }
});
