import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DaemonExtensionContext } from "../../packages/server/src/server/extension";
import { DEVICE_WS_PATH, isPrivatePeer, REDEEM_BODY_MAX, REDEEM_PATH } from "./device-http";
import { REDEEM_LIMITS, WRONG_CODE } from "./devices";
import { createTrustmeExtension } from "./extension";

const HOST = "https://trustme.example.test";

interface Output {
  code?: string;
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
    body: { encoding: "empty" },
    error: null,
  };
  await extension.start!({
    hoorseHome: join(root, "daemon"),
    serverId: "srv",
    daemonVersion: "0.0.0",
    e2eePublicKey: null,
    bridge: {
      async forward() {
        return { payload: missing };
      },
      publish() {},
      observeEvents() {
        return () => {};
      },
    } as unknown as DaemonExtensionContext["bridge"],
    logger: { warn() {}, info() {} } as unknown as DaemonExtensionContext["logger"],
    disconnect: (principalId) => disconnected.push(principalId),
  });
  const rpc = async (principalId: string, method: string, input: unknown = {}) =>
    extension.openCodeScope!(principalId)!.answer!({
      type: "opencode.call.request",
      requestId: "r",
      method: "POST",
      path: `/api/rpc/opencode-improved/${method}`,
      body: { input },
    }) as Promise<{ status: number; body: { output?: Output; error?: string } }>;
  const redeem = (body: unknown, peer: string, headers: Record<string, string> = {}) =>
    extension.http!(
      new Request(HOST + REDEEM_PATH, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: typeof body === "string" ? body : JSON.stringify(body),
      }),
      true,
      peer,
    ) as Promise<Response>;
  return { root, agent, extension, rpc, redeem, disconnected };
}

test("a person signs a device in with a code; the device connects as them on the device path only, until they sign it out", async () => {
  const h = await signedInHousehold();
  try {
    // Robin, signed in on the web (an Access identity), makes a code.
    const paired = await h.rpc("robin", "trustme.devices.pair");
    expect(paired.status).toBe(200);
    const code = paired.body.output!.code!;

    // Redeemed through the tunnel's connector (loopback), as the phone's address.
    const reply = await h.redeem(
      { code, name: "Robin's phone", platform: "android" },
      "127.0.0.1",
      {
        "cf-connecting-ip": "198.51.100.7",
      },
    );
    expect(reply.status).toBe(200);
    expect(reply.headers.get("cache-control")).toBe("no-store");
    const { token } = (await reply.json()) as { token: string };
    expect(Object.keys(await (await h.redeem({ code }, "127.0.0.1")).json())).toEqual(["error"]);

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
    const id = listed.body.output!.devices![0]!.id;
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

test("redeem: loopback and the tailnet only, POST, a small JSON body, and failures limited per address", async () => {
  const h = await signedInHousehold();
  try {
    const code = (await h.rpc("alex", "trustme.devices.pair")).body.output!.code!;
    // A LAN address would carry the token in plain HTTP.
    expect((await h.redeem({ code }, "172.16.0.20")).status).toBe(403);
    expect(
      ((await h.extension.http!(new Request(HOST + REDEEM_PATH), true, "127.0.0.1")) as Response)
        .status,
    ).toBe(405);
    expect((await h.redeem("x".repeat(REDEEM_BODY_MAX + 1), "127.0.0.1")).status).toBe(413);
    expect((await h.redeem("{", "127.0.0.1")).status).toBe(400);
    for (let i = 0; i < REDEEM_LIMITS.perAddress; i++) {
      const wrong = await h.redeem({ code: "0000000000" }, "127.0.0.1", {
        "cf-connecting-ip": "203.0.113.9",
      });
      expect(await wrong.json()).toEqual({ error: WRONG_CODE });
    }
    // That address waits; the right code from another works, here over the tailnet.
    expect(
      (await h.redeem({ code }, "127.0.0.1", { "cf-connecting-ip": "203.0.113.9" })).status,
    ).toBe(429);
    expect((await h.redeem({ code, platform: "macos" }, "100.64.0.7")).status).toBe(200);
    expect([
      isPrivatePeer("::1"),
      isPrivatePeer("100.127.0.1"),
      isPrivatePeer("100.128.0.1"),
    ]).toEqual([true, true, false]);
  } finally {
    await h.extension.stop!();
    await rm(h.root, { recursive: true, force: true });
  }
});
