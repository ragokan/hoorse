// Trustme's household boundary over a real daemon and an isolated OpenCode: what a household member's connection may
// ask, and that the maintainer's own connection stays as before (docs/trustme.md, docs/security.md). The household is
// made up: Alex is the maintainer (the local person), Robin a member.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { deflateSync } from "node:zlib";
import {
  createEncryptedTransportFactory,
  decodeDaemonPublicKey,
  E2EE_WS_PATH,
} from "@hoorse/client/e2ee";
import { nobleE2eePrimitives } from "@hoorse/client/e2ee/noble";
import { field } from "@hoorse/protocol/guards";
import { DaemonClient } from "@hoorse/client/internal/daemon-client";
import { createWebSocketTransportFactory } from "@hoorse/client/internal/daemon-client-websocket-transport";
import { hashDaemonPassword } from "../../packages/server/src/server/auth";
import { createHoorseDaemon } from "../../packages/server/src/server/bootstrap";
import { createLogger } from "../../packages/server/src/server/logger";
import { BunWebSocket } from "../../packages/server/src/server/test-utils/bun-websocket";
import { git } from "../../packages/server/src/server/test-utils/git-daemon";
import { isolatedOpenCode } from "../../packages/server/src/opencode/test-utils/isolated";
import { awaitActivePlugins } from "../../test-utils/opencode";
import { AccessCerts } from "./access";
import { Devices } from "./devices";
import { createTrustmeExtension } from "./extension";

const TUNNEL = "trustme.example.test";
const TEAM = "household.cloudflareaccess.com";
const PASSWORD = "maintainer-only";
const OUTSIDE = "a file outside the household";

function put(file: string, text: string) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

async function household() {
  Object.assign(process.env, {
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.invalid",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.invalid",
  });
  const service = await isolatedOpenCode({
    projectConfig: true,
    plugins: [join(import.meta.dirname, "../../packages/oc-plugin")],
  });
  await awaitActivePlugins(service, "opencode-improved");
  const base = realpathSync(mkdtempSync(join(tmpdir(), "member-scope-")));
  const root = join(base, "trustme");
  const own = join(root, "agents", "robins-agent");
  const other = join(root, "agents", "alexs-agent");
  const outside = join(base, "outside", "host.txt");
  put(join(own, "own.txt"), "robin's own file\n");
  put(join(own, "files", "note.txt"), "robin's note\n");
  // A command the host defines: OpenCode runs the shell syntax its arguments carry.
  put(join(own, ".opencode", "commands", "say.md"), "Say $ARGUMENTS\n");
  put(join(other, "secret.txt"), "alex's secret\n");
  put(join(other, "sub", "x.txt"), "x\n");
  put(join(root, "memory", "people", "alex.md"), "- alex's private memory\n");
  put(outside, OUTSIDE);
  // An agent can make links inside its own folder's files/.
  symlinkSync(other, join(own, "files", "to-other"));
  symlinkSync(join(other, "secret.txt"), join(own, "files", "secret-link"));
  symlinkSync(own, join(own, "files", "to-self"));
  await git(own, ["init", "-q", "-b", "main"]);
  await git(other, ["init", "-q", "-b", "main"]);
  put(
    join(root, "daemon", "people.json"),
    JSON.stringify({
      access: { team: TEAM, aud: ["aud"] },
      local: "alex",
      people: [
        { id: "alex", name: "Alex", email: "alex@example.test" },
        { id: "robin", name: "Robin", email: "robin@example.test" },
      ],
    }),
  );
  put(
    join(root, "daemon", "config.json"),
    JSON.stringify({
      version: 1,
      daemon: { hostnames: [TUNNEL], encryptedHostnames: [TUNNEL] },
    }),
  );
  put(
    join(root, "daemon", "agents.json"),
    JSON.stringify({
      agents: {
        [other]: { owner: "alex", sharedWith: [] },
        [own]: { owner: "robin", sharedWith: [] },
      },
    }),
  );

  const keys = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const jwk = await crypto.subtle.exportKey("jwk", keys.publicKey);
  const certs = new AccessCerts(
    (team) => `https://${team}/certs`,
    Object.assign(async () => Response.json({ keys: [{ ...jwk, kid: "k1" }] }), {
      preconnect: () => {},
    }),
  );
  const sign = async (email: string) => {
    const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const now = Math.floor(Date.now() / 1000);
    const head = `${part({ alg: "RS256", kid: "k1" })}.${part({ iss: `https://${TEAM}`, aud: ["aud"], exp: now + 3600, nbf: now - 10, email })}`;
    const signature = await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      keys.privateKey,
      new TextEncoder().encode(head),
    );
    return `${head}.${Buffer.from(signature).toString("base64url")}`;
  };

  const restarts: unknown[] = [];
  const hoorseHome = join(root, "daemon");
  const daemon = await createHoorseDaemon(
    {
      listen: "127.0.0.1:0",
      hoorseHome,
      corsAllowedOrigins: [],
      auth: { password: hashDaemonPassword(PASSWORD) },
      hostnames: [TUNNEL],
      encryptedHostnames: [TUNNEL],
      onLifecycleIntent: (intent) => void restarts.push(intent),
    },
    createLogger({ level: "silent" }),
    {
      extension: createTrustmeExtension({ root, certs }),
      opencodeBridge: {
        serviceFile: service.serviceFile,
        controlFolder: join(service.root, "data", "opencode-improved", "control"),
      },
      opencodeDiscovery: { environment: service.env },
      fileDelete: { platform: "win32" },
    },
  );
  await daemon.start();
  const bound = daemon.getListenTarget();
  if (bound?.type !== "tcp") throw new Error("no port");
  const { port } = bound;
  const key = decodeDaemonPublicKey(
    JSON.parse(readFileSync(join(hoorseHome, "e2ee-key.json"), "utf8")).publicKey,
  );
  const { token } = new Devices(root).issue("robin", {
    name: "Robin's phone",
    platform: "android",
  });
  const clients: DaemonClient[] = [];
  const connect = async (
    path: string,
    options: { host?: string; jwt?: string; password?: string; encrypted?: true },
  ) => {
    const sockets = createWebSocketTransportFactory(
      (url, extra) =>
        new BunWebSocket(url, {
          protocols: extra?.protocols,
          headers: {
            ...extra?.headers,
            ...(options.host ? { Host: options.host } : {}),
            ...(options.jwt ? { "cf-access-jwt-assertion": options.jwt } : {}),
          },
        }),
    );
    const client = new DaemonClient({
      url: `ws://127.0.0.1:${port}${path}`,
      clientId: crypto.randomUUID(),
      reconnect: { enabled: false },
      ...(options.password ? { password: options.password } : {}),
      transportFactory: options.encrypted
        ? createEncryptedTransportFactory(sockets, key, { primitives: nobleE2eePrimitives })
        : sockets,
    });
    await client.connect();
    clients.push(client);
    return client;
  };
  return {
    base,
    root,
    own,
    other,
    outside,
    port,
    restarts,
    service,
    // Robin in the web app, through Access; Robin's phone with its device token; Alex with the daemon password.
    member: await connect(E2EE_WS_PATH, {
      host: TUNNEL,
      jwt: await sign("robin@example.test"),
      encrypted: true,
    }),
    phone: await connect("/ws", { password: token }),
    owner: await connect("/ws", { password: PASSWORD }),
    async close() {
      await Promise.all(clients.map((client) => client.close()));
      await daemon.stop();
      await service.close();
      rmSync(base, { recursive: true, force: true });
    },
  };
}

let home: Awaited<ReturnType<typeof household>>;
beforeAll(async () => {
  home = await household();
}, 120_000);
afterAll(async () => {
  await home?.close();
}, 60_000);

/** "allowed", or the code the daemon refused with. */
const outcome = (call: Promise<unknown>) =>
  call.then(
    () => "allowed",
    (error: { code?: string; message: string }) => error.code ?? error.message,
  );

type Method = "GET" | "POST" | "PATCH" | "DELETE";
const tunnel = (
  client: DaemonClient,
  method: Method,
  path: string,
  body?: unknown,
  query?: Record<string, string>,
) =>
  client.opencode.call({
    method,
    path,
    ...(body === undefined ? {} : { body }),
    ...(query ? { query } : {}),
  });
const at = (directory: string) => ({ "location[directory]": directory });

/** A real PNG of random pixels: over the 256 KiB the app inlines, so it uploads and sends the file. */
function photo(size: number): Buffer {
  const chunk = (name: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(name), data]);
    const out = Buffer.alloc(data.length + 12);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(Bun.hash.crc32(body), data.length + 8);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 2;
  const pixels = Buffer.alloc((size * 3 + 1) * size);
  for (let row = 0; row < size; row += 1)
    crypto.getRandomValues(pixels.subarray(row * (size * 3 + 1) + 1, (row + 1) * (size * 3 + 1)));
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(pixels)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
async function session(client: DaemonClient, directory: string) {
  const reply = await tunnel(client, "POST", "/api/session", { location: { directory } });
  const id = field(field(field(reply.body, "data"), "data"), "id");
  if (typeof id !== "string") throw new Error(`No session: ${JSON.stringify(reply.body)}`);
  return id;
}

/** Waits for something the daemon does on its own time. */
async function eventually(done: () => boolean) {
  for (const deadline = Date.now() + 15_000; !done(); await Bun.sleep(20))
    if (Date.now() > deadline) throw new Error("It never happened");
}

const messageId = () => "msg_" + crypto.randomUUID().replaceAll("-", "");
const prompt = (client: DaemonClient, id: string, uri: string) =>
  tunnel(client, "POST", `/api/session/${id}/prompt`, {
    id: messageId(),
    text: "read this",
    files: [{ uri, name: "f.txt" }],
  });

describe("a household member", () => {
  test("asks the daemon only for what a member needs; git and the daemon itself are the maintainer's", async () => {
    const { member, phone, own } = home;
    const refused = [
      member.getGitStatus(own),
      phone.getGitStatus(own),
      member.listGitRepos(own),
      member.listDaemonLogs(),
      member.clearDaemonLogs(),
      member.getDaemonConfig(),
      member.reloadDaemonConfig(),
      member.createDirectory({ cwd: own, parentPath: ".", name: "made" }),
      member.listMachines(),
      member.getOpenDesignUsage(),
      member.observeConnectedClients().ready,
      member.restartServer("test", undefined, { timeout: 3_000 }),
    ];
    expect(await Promise.all(refused.map(outcome))).toEqual(refused.map(() => "access_denied"));
    expect(existsSync(join(own, "made"))).toBe(false);
    expect(home.restarts).toEqual([]);
    expect(await outcome(member.getDaemonStatus())).toBe("allowed");
    const uploaded = await member.uploadFile({
      fileName: "from-robin.txt",
      mimeType: "text/plain",
      bytes: new TextEncoder().encode("from robin"),
    });
    expect(uploaded.error).toBeNull();
  }, 60_000);

  test("reaches files only through an agent folder itself", async () => {
    const { member, phone, own, other, root } = home;
    const elsewhere = [other, root, "/", join(own, "files"), join(own, "files", "to-other")];
    for (const cwd of [...elsewhere, join(own, "files", "to-self")]) {
      const calls = [
        member.listDirectory(cwd, "."),
        phone.listDirectory(cwd, "."),
        member.readFile(cwd, "secret.txt"),
        member.subscribeFile({ cwd, path: "secret.txt" }, () => {}),
        member.requestDownloadToken(cwd, "secret.txt"),
        member.deleteEntry({ cwd, path: "secret.txt" }),
        member.getDirectorySuggestions({ cwd, query: "s", includeFiles: true }),
      ];
      expect({ cwd, outcomes: await Promise.all(calls.map(outcome)) }).toEqual({
        cwd,
        outcomes: calls.map(() => "access_denied"),
      });
    }
    expect(await outcome(member.getDirectorySuggestions({ query: "s" }))).toBe("access_denied");
    expect(existsSync(join(other, "secret.txt"))).toBe(true);
    // A link that leaves the agent folder stays refused by the file service itself.
    await expect(member.readFile(own, "files/secret-link")).rejects.toThrow();

    expect((await member.listDirectory(own, ".")).entries.map((entry) => entry.name)).toContain(
      "own.txt",
    );
    expect(
      await outcome(member.getDirectorySuggestions({ cwd: own, query: "own", includeFiles: true })),
    ).toBe("allowed");
    const download = await member.requestDownloadToken(own, "own.txt");
    expect(download.error).toBeNull();
    const response = await fetch(
      `http://127.0.0.1:${home.port}/api/files/download?token=${download.token}`,
    );
    expect(await response.text()).toBe("robin's own file\n");
    expect(await outcome(member.deleteEntry({ cwd: own, path: "files/note.txt" }))).toBe("allowed");
    expect(existsSync(join(own, "files", "note.txt"))).toBe(false);
  }, 60_000);

  test("attaches only files that are really in an agent folder or the daemon's uploads", async () => {
    const { member, own, other, root, outside } = home;
    const id = await session(member, own);
    const refused = [
      `file://${outside}`,
      `file://localhost${outside}`,
      `FILE://${outside}`,
      `file:${outside}`,
      ` file://${outside}`,
      `fi\tle://${outside}`,
      `file://${own}/%2e%2e/%2e%2e/%2e%2e/outside/host.txt`,
      `file://${own}/..%2F..%2F..%2Foutside%2Fhost.txt`,
      `file://${other}/secret.txt`,
      `file://${own}/files/secret-link`,
      `file://${own}/files/to-other/secret.txt`,
      `file://${root}/memory/people/alex.md`,
      `file://${root}/daemon/people.json`,
    ];
    for (const uri of refused)
      expect({ uri, outcome: await outcome(prompt(member, id, uri)) }).toEqual({
        uri,
        outcome: "permission_denied",
      });
    expect(
      await outcome(
        tunnel(member, "POST", `/api/session/${id}/generate`, {
          prompt: "read this",
          files: [{ uri: `file://${outside}` }],
        }),
      ),
    ).toBe("permission_denied");

    const uploaded = await member.uploadFile({
      fileName: "from robin.txt",
      mimeType: "text/plain",
      bytes: new TextEncoder().encode("from robin"),
    });
    for (const uri of [
      `file://${own}/own.txt`,
      `file://${uploaded.file!.path.split("/").map(encodeURIComponent).join("/")}`,
      "data:text/plain;base64,aGk=",
    ])
      expect({ uri, status: (await prompt(member, id, uri)).status }).toEqual({ uri, status: 200 });
    const messages = await tunnel(member, "GET", `/api/session/${id}/message`);
    expect(JSON.stringify(messages.body)).not.toContain(Buffer.from(OUTSIDE).toString("base64"));
  }, 60_000);

  test("runs in an agent folder itself, never a folder inside it or a link", async () => {
    const { member, own, other, base } = home;
    const elsewhere = [
      join(own, "files"),
      join(own, "files", "to-other"),
      join(own, "files", "to-self"),
      join(base, "outside"),
      other,
    ];
    for (const directory of elsewhere) {
      const calls = [
        tunnel(member, "GET", "/api/location", undefined, at(directory)),
        tunnel(member, "POST", "/api/session", { location: { directory } }),
        tunnel(member, "POST", "/api/experimental/automation", {
          sessionID: "ses_none",
          directory,
          name: "elsewhere",
          trigger: { type: "every", every: "1 day" },
          action: { type: "prompt", prompt: "hello" },
        }),
      ];
      expect({ directory, outcomes: await Promise.all(calls.map(outcome)) }).toEqual({
        directory,
        outcomes: calls.map(() => "permission_denied"),
      });
    }
    // A session already in a folder inside the agent's (made outside the tunnel) is not the member's to use.
    const inside = await home.service.client.session.create({
      location: { directory: join(own, "files") },
    });
    expect(await outcome(prompt(member, inside.id, "data:text/plain;base64,aGk="))).toBe(
      "permission_denied",
    );
    // So is an automation that runs there.
    const automation = await home.service.client.experimental.automation.create({
      sessionID: inside.id,
      directory: join(own, "files"),
      name: "inside",
      trigger: { type: "every", every: "1 day" },
      action: { type: "prompt", prompt: "hello" },
    });
    expect(
      await outcome(tunnel(member, "POST", `/api/experimental/automation/${automation.id}/run`)),
    ).toBe("permission_denied");
    expect(await outcome(tunnel(member, "GET", "/api/location", undefined, at(own)))).toBe(
      "allowed",
    );
    expect(await session(member, own)).toStartWith("ses_");
  }, 60_000);

  // The app's own calls, so a tighter rule that would break a screen fails here.
  test("still sends a photo and reads it back from the chat, never from the upload", async () => {
    const { member, own, service } = home;
    const bytes = photo(400);
    expect(bytes.byteLength).toBeGreaterThan(256 * 1024);
    // preparePromptFile: upload, then prompt with the upload's `file:` URI.
    const uploaded = await member.uploadFile({
      fileName: "photo of me.png",
      mimeType: "image/png",
      bytes: new Uint8Array(bytes),
    });
    const path = uploaded.file!.path;
    const id = await session(member, own);
    const uri = `file://${path.split("/").map(encodeURIComponent).join("/")}`;
    expect((await prompt(member, id, uri)).status).toBe(200);
    await service.client.experimental.session.wait({ sessionID: id });
    // The sent bubble, its full-size viewer and Save all draw `data:<mime>;base64,<data>` from the message.
    const reply = await tunnel(member, "GET", `/api/session/${id}/message`);
    const messages: unknown = field(field(reply.body, "data"), "data");
    const sent = (Array.isArray(messages) ? messages : []).find(
      (message) => field(message, "type") === "user",
    );
    const files: unknown = field(sent, "files");
    const file = Array.isArray(files) ? files[0] : undefined;
    // OpenCode may re-encode a large picture; whatever it keeps is in the message.
    expect(String(field(file, "mime"))).toStartWith("image/");
    const kept = Buffer.from(String(field(file, "data")), "base64");
    expect(kept.byteLength).toBeGreaterThan(64 * 1024);
    // Nothing reads the upload by its path, and a member can't.
    expect(await outcome(member.readFile("/", path))).toBe("access_denied");
  }, 60_000);

  test("still opens a file in its folder, a picture the agent made, and the Files dialog's Delete", async () => {
    const { member, own, port } = home;
    const bytes = photo(32);
    // generate_image saves to <agent folder>/images/ (opencode-plugin/src/images.ts); its row links that path.
    const made = join(own, "images", "image-20261223-101010-abc123.png");
    put(join(own, "trip", "plan.txt"), "a plan\n");
    mkdirSync(dirname(made), { recursive: true });
    writeFileSync(made, bytes);
    const names = async (path: string) =>
      (await member.listDirectory(own, path)).entries.map((entry) => entry.name);
    expect(await names(".")).toContain("images");
    expect(await names("images")).toEqual(["image-20261223-101010-abc123.png"]);
    expect(
      (await member.getDirectorySuggestions({ cwd: own, query: "plan", includeFiles: true })).error,
    ).toBeNull();
    // A file link or tab, and Download: a read of the absolute path from the session's folder.
    expect((await member.readFile(own, made)).bytes).toEqual(new Uint8Array(bytes));
    const watch = await member.subscribeFile({ cwd: own, path: made }, () => {});
    expect(watch.initial.status).toBe("ready");
    await watch.unsubscribe();
    const token = await member.requestDownloadToken(own, made);
    const download = await fetch(
      `http://127.0.0.1:${port}/api/files/download?token=${token.token}`,
    );
    expect(new Uint8Array(await download.arrayBuffer())).toEqual(new Uint8Array(bytes));
    // Delete, of a file and of a folder.
    for (const path of ["images/image-20261223-101010-abc123.png", "trip"]) {
      const deleted = await member.deleteEntry({ cwd: own, path });
      expect({ path, error: deleted.error }).toEqual({ path, error: null });
      expect(existsSync(join(own, path))).toBe(false);
    }
  }, 60_000);
});

describe("an agent a member makes", () => {
  test("is listed with the name and picture its OpenCode project has", async () => {
    const { member, service } = home;
    const rpc = async (method: string, input: unknown) => {
      const path = `/api/rpc/opencode-improved/trustme.${method}`;
      const answer = await member.opencode.call({ method: "POST", path, body: { input } });
      return field(field(answer.body, "data"), "output");
    };
    const made = field(
      await rpc("agent.create", { name: "Trip Planner", icon: "bot", color: "#336699" }),
      "agent",
    );
    const listed = field(await rpc("agents.list", {}), "agents");
    expect(listed).toContainEqual(
      expect.objectContaining({
        directory: field(made, "directory"),
        name: "Trip Planner",
        icon: field(made, "icon"),
      }),
    );
    // From the project itself, not from Trustme's own files.
    const projects = await service.client.project.list();
    const project = projects.find((row) => row.canonical === field(made, "directory"));
    expect(project?.name).toBe("Trip Planner");
  }, 60_000);
});
describe("a household member's tunnel", () => {
  const rpc = (method: string, input: unknown, directory?: string) =>
    tunnel(
      home.member,
      "POST",
      `/api/rpc/opencode-improved/${method}`,
      { input },
      directory === undefined ? undefined : at(directory),
    );
  const prompts = { type: "prompt" as const, prompt: "hello" };
  const daily = { type: "every" as const, every: "1 day" };

  test("refuses what the app never calls, and what would run on the host", async () => {
    const { member, own, base } = home;
    const id = await session(member, own);
    const marker = join(base, "ran-on-the-host");
    const create = (body: Record<string, unknown>) =>
      tunnel(member, "POST", "/api/experimental/automation", {
        sessionID: id,
        directory: own,
        name: "member",
        trigger: daily,
        action: prompts,
        ...body,
      });
    const calls = {
      "config.write": rpc("config.write", { expectedRevision: "none", edits: [] }),
      "config.read": rpc("config.read", {}),
      "mcp.folder.set": rpc("mcp.folder.set", { name: "x", enabled: true }, own),
      "work.state": rpc("work.state", { sessionID: id }),
      "board.mine": rpc("board.mine", {}),
      "vcs.status": tunnel(member, "GET", "/api/vcs/status", undefined, at(own)),
      "vcs.diff": tunnel(member, "GET", "/api/vcs/diff", undefined, at(own)),
      "vcs.init": tunnel(member, "POST", "/api/vcs/init", undefined, at(own)),
      "worktree.remove": tunnel(member, "DELETE", "/api/worktree", {
        projectID: "none",
        directory: own,
        force: true,
      }),
      "integration.connect.key": tunnel(
        member,
        "POST",
        "/api/integration/openai/connect/key",
        { key: "none" },
        at(own),
      ),
      "session.command": tunnel(member, "POST", `/api/session/${id}/command`, {
        name: "say",
        text: `!\`touch ${marker}\``,
      }),
      "session.switchAgent": tunnel(member, "POST", `/api/session/${id}/agent`, {
        agent: "build",
      }),
      "session.create with an agent": tunnel(member, "POST", "/api/session", {
        agent: "build",
        location: { directory: own },
      }),
      "session.create with permissions": tunnel(member, "POST", "/api/session", {
        permissions: [{ action: "*", resource: "*", effect: "allow" }],
        location: { directory: own },
      }),
      "session.update permissions": tunnel(member, "PATCH", `/api/session/${id}`, {
        permissions: [{ action: "*", resource: "*", effect: "allow" }],
      }),
      "a shell schedule": create({ action: { type: "shell", command: `touch ${marker}` } }),
      "a code schedule": create({ action: { type: "code", code: "return 1" } }),
      "an event schedule": create({ trigger: { type: "event", server: "x", event: "y" } }),
      "a subagent schedule": create({ action: { ...prompts, to: { subagent: "general" } } }),
    };
    const outcomes = await Promise.all(Object.values(calls).map(outcome));
    expect(Object.fromEntries(Object.keys(calls).map((name, i) => [name, outcomes[i]]))).toEqual(
      Object.fromEntries(Object.keys(calls).map((name) => [name, "permission_denied"])),
    );
    await Bun.sleep(1_000);
    expect(existsSync(marker)).toBe(false);
  }, 60_000);

  test("can't run or change a shell schedule someone else left in its agent", async () => {
    const { member, own, base, service } = home;
    const marker = join(base, "schedule-ran-on-the-host");
    const id = await session(member, own);
    const shell = await service.client.experimental.automation.create({
      sessionID: id,
      directory: own,
      name: "shell",
      trigger: daily,
      action: { type: "shell", command: `touch ${marker}` },
    });
    const path = `/api/experimental/automation/${shell.id}`;
    const calls = [
      tunnel(member, "POST", `${path}/run`),
      tunnel(member, "POST", `${path}/resume`),
      tunnel(member, "PATCH", path, { trigger: { type: "every", every: "1 minute" } }),
    ];
    // All watched from the start: a refusal nobody waits for yet fails the test as an unhandled rejection.
    expect(await Promise.all(calls.map(outcome))).toEqual(calls.map(() => "permission_denied"));
    await Bun.sleep(1_000);
    expect(existsSync(marker)).toBe(false);
    expect((await tunnel(member, "POST", `${path}/pause`)).status).toBe(200);
    expect((await tunnel(member, "DELETE", path)).status).toBe(204);
  }, 60_000);

  test("still does what the app does", async () => {
    const { member, own } = home;
    const id = await session(member, own);
    const created = await tunnel(member, "POST", "/api/experimental/automation", {
      sessionID: id,
      directory: own,
      name: "morning",
      trigger: daily,
      action: { ...prompts, to: { session: id } },
    });
    const automation = field(field(field(created.body, "data"), "data"), "id");
    expect(typeof automation).toBe("string");
    const path = `/api/experimental/automation/${String(automation)}`;
    for (const step of ["run", "pause", "resume"])
      expect((await tunnel(member, "POST", `${path}/${step}`)).status).toBeLessThan(300);
    expect((await tunnel(member, "DELETE", path)).status).toBe(204);
    const calls = [
      tunnel(member, "GET", "/api/info"),
      tunnel(member, "GET", "/api/session"),
      tunnel(member, "GET", "/api/experimental/automation"),
      tunnel(member, "GET", "/api/command", undefined, at(own)),
      tunnel(member, "GET", "/api/skill", undefined, at(own)),
      tunnel(member, "PATCH", `/api/session/${id}`, { title: "renamed" }),
      rpc("info.get", {}),
      rpc("catalog.agent.list", {}, own),
      rpc("catalog.model.list", {}, own),
      rpc("sessions.pending.list", { sessions: [{ id, location: { directory: own } }] }),
      rpc("marks.snapshot", {}),
      rpc("trustme.agents.list", null),
    ];
    for (const reply of await Promise.all(calls)) expect(reply.status).toBeLessThan(300);
  }, 60_000);

  // The app saves an edited schedule in place; an 0.1.10 phone on the same server still makes a copy and deletes the old one.
  test("edits a schedule in place, beside a phone that replaces it", async () => {
    const { member, phone, own, other, service } = home;
    const base = "/api/experimental/automation";
    const id = await session(member, own);
    const says = (text: string) => ({ ...prompts, prompt: text, to: { session: id } });
    const make = async (client: DaemonClient, name: string, trigger: unknown) => {
      const body = { sessionID: id, directory: own, name, trigger, action: says("hello") };
      const created = await tunnel(client, "POST", base, body);
      return String(field(field(field(created.body, "data"), "data"), "id"));
    };
    const native = service.client.experimental.automation;
    const get = (automationID: string) => native.get({ automationID });
    const edit = (automationID: string, body: Record<string, unknown>) =>
      tunnel(member, "PATCH", `${base}/${automationID}`, body);
    const zone = { type: "cron", cron: "0 9 * * *", tz: "Pacific/Auckland" };

    // Paused stays paused, with a new time too, and nothing else moves.
    const paused = await make(member, "paused", zone);
    await tunnel(member, "POST", `${base}/${paused}/pause`);
    const before = await get(paused);
    expect((await edit(paused, { name: "renamed", action: says("changed") })).status).toBe(200);
    expect(await get(paused)).toEqual({
      ...before,
      name: "renamed",
      action: { ...before.action, ...says("changed") },
      time: { ...before.time, updated: expect.any(Number) },
    });
    expect((await get(paused)).tz).toBe("Pacific/Auckland");
    await edit(paused, { trigger: { type: "cron", cron: "0 10 * * *" } });
    const moved = await get(paused);
    expect(moved.status).toBe("paused");
    // A new time without a zone is on the host's clock, as in a new schedule.
    const fresh = await get(await make(member, "fresh", { type: "cron", cron: "0 10 * * *" }));
    expect(moved.tz).toBe(fresh.tz);

    // One that runs meanwhile keeps its run.
    const running = await make(member, "running", daily);
    const results = await Promise.all([
      tunnel(member, "POST", `${base}/${running}/run`),
      edit(running, { name: "edited while running" }),
    ]);
    expect(results.map((result) => result.status < 300)).toEqual([true, true]);
    expect(await get(running)).toMatchObject({
      name: "edited while running",
      runCount: 1,
      status: "active",
    });

    // A one-off that has run stays done under a new name, and runs again at a new time.
    const once = await make(member, "once", { type: "at", at: "in 1 second" });
    for (let i = 0; i < 100 && (await get(once)).status !== "done"; i++) await Bun.sleep(100);
    expect((await get(once)).status).toBe("done");
    await edit(once, { name: "once more" });
    expect((await get(once)).status).toBe("done");
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
    await edit(once, { trigger: { type: "at", at: tomorrow } });
    expect(await get(once)).toMatchObject({ status: "active", runCount: 1 });

    // A new time after the end date is refused whole, with the status the app waits for before it drops the date.
    const ending = await make(member, "ending", daily);
    const soon = new Date(Date.now() + 3 * 86_400_000).toISOString();
    await edit(ending, { expires: soon });
    const kept = await get(ending);
    const after = { type: "at", at: new Date(Date.now() + 4 * 86_400_000).toISOString() };
    expect((await edit(ending, { name: "moved", trigger: after })).status).toBe(400);
    expect(await get(ending)).toEqual(kept);
    expect((await edit(ending, { trigger: { type: "at", at: tomorrow } })).status).toBe(200);
    expect((await get(ending)).expires).toEqual(kept.expires);
    expect((await edit(ending, { trigger: after, expires: false })).status).toBe(200);
    expect(await get(ending)).toMatchObject({ status: "active", trigger: after });
    expect((await get(ending)).expires).toBeUndefined();

    // A person can't change another's schedule, or point their own at another's chat.
    const theirs = await service.client.session.create({ location: { directory: other } });
    const hidden = await native.create({
      sessionID: theirs.id,
      directory: other,
      name: "theirs",
      trigger: daily,
      action: prompts,
    });
    expect(await outcome(edit(hidden.id, { name: "mine" }))).toBe("permission_denied");
    const redirected = { ...prompts, to: { session: theirs.id } };
    expect(await outcome(edit(running, { action: redirected }))).toBe("permission_denied");

    // The 0.1.10 phone's edit: a paused copy, then the old one goes. The web app's edit of the old one then fails.
    const copy = await make(phone, "copied by the phone", zone);
    await tunnel(phone, "POST", `${base}/${copy}/pause`);
    expect((await tunnel(phone, "DELETE", `${base}/${paused}`)).status).toBe(204);
    expect(await outcome(edit(paused, { name: "too late" }))).not.toBe("allowed");
    expect((await tunnel(member, "GET", `${base}/${paused}`)).status).toBe(404);
    expect(await get(copy)).toMatchObject({ name: "copied by the phone", status: "paused" });
    // And the phone replaces one the web app edited.
    expect((await tunnel(phone, "DELETE", `${base}/${running}`)).status).toBe(204);
    const left = (await native.list({ directory: own })).map((item) => item.name);
    expect(left).toContain("copied by the phone");
    expect(left).not.toContain("edited while running");
  }, 60_000);

  test("learns nothing about the host from a link in its folder, there or not", async () => {
    const { member, own, other, base, outside } = home;
    const links = join(own, "links");
    mkdirSync(links);
    // Links an agent could plant: to what is there, to what isn't, through another link and back up through one.
    const planted = {
      agent: join(other, "secret.txt"),
      "agent-missing": join(other, "missing.txt"),
      host: outside,
      "host-missing": join(base, "outside", "missing.txt"),
      relative: "../../alexs-agent/missing.txt",
      chain: "host-missing",
      "to-outside": join(base, "outside"),
      detour: "to-outside/../missing",
    };
    for (const [name, target] of Object.entries(planted)) symlinkSync(target, join(links, name));
    const paths = [
      ...Object.keys(planted).flatMap((name) => [`links/${name}`, `links/${name}/deeper`]),
      outside,
      join(base, "outside", "missing.txt"),
      "../alexs-agent/secret.txt",
    ];
    for (const path of paths) {
      const calls = [
        member.listDirectory(own, path),
        member.readFile(own, path),
        member.statPath(own, path),
        member.statPath("/", join(own, path)),
        member.subscribeFile({ cwd: own, path }, () => {}),
        member.requestDownloadToken(own, path),
        member.deleteEntry({ cwd: own, path }),
      ];
      expect({ path, outcomes: await Promise.all(calls.map(outcome)) }).toEqual({
        path,
        outcomes: calls.map(() => "access_denied"),
      });
    }
    for (const query of [outside, join(base, "outside") + "/", "../alexs-agent/", "./../../"])
      for (const includeFiles of [true, false]) {
        const found = await member.getDirectorySuggestions({
          cwd: own,
          query,
          includeFiles,
          matchMode: "suffix",
        });
        expect(JSON.stringify(found.entries)).not.toMatch(/host\.txt|secret\.txt|alexs-agent/);
      }
    // Links that stay inside, and names that aren't there yet, are the file service's to answer.
    symlinkSync("../own.txt", join(links, "inside"));
    symlinkSync(join(own, "own.txt"), join(links, "inside-absolute"));
    for (const path of ["links/inside", "links/inside-absolute", join(own, "own.txt")])
      expect({ path, content: (await member.readFile(own, path)).bytes.byteLength }).toEqual({
        path,
        content: 17,
      });
    expect(await outcome(member.readFile(own, "links/nothing"))).not.toBe("access_denied");
    expect(await member.statPath(own, "own.txt")).toBe("file");
    expect(await member.statPath(own, "links")).toBe("directory");
  }, 60_000);

  test("learns nothing about the host from a folder or a file its tunnel names, there or not", async () => {
    const { member, own, base, outside } = home;
    const there = [join(base, "outside"), outside];
    const missing = [join(base, "nowhere"), join(base, "outside", "nothing.txt")];
    for (const directory of [...there, ...missing]) {
      const calls = [
        tunnel(member, "GET", "/api/location", undefined, at(directory)),
        tunnel(member, "GET", "/api/fs/read/host.txt", undefined, at(directory)),
        tunnel(member, "POST", "/api/session", { location: { directory } }),
        tunnel(member, "POST", "/api/rpc/opencode-improved/catalog.agent.list", {}, at(directory)),
      ];
      expect({ directory, outcomes: await Promise.all(calls.map(outcome)) }).toEqual({
        directory,
        outcomes: calls.map(() => "permission_denied"),
      });
    }
    // The links the file requests above were refused for, read through OpenCode instead.
    for (const name of ["agent", "agent-missing", "host", "host-missing", "detour", " spaced"]) {
      if (name === " spaced") symlinkSync(join(base, "nowhere"), join(own, "links", name));
      const calls = [
        tunnel(member, "GET", `/api/fs/read/links/${encodeURIComponent(name)}`, undefined, at(own)),
        tunnel(member, "GET", "/api/fs/list", undefined, { ...at(own), path: `links/${name}` }),
      ];
      expect({ name, outcomes: await Promise.all(calls.map(outcome)) }).toEqual({
        name,
        outcomes: calls.map(() => "permission_denied"),
      });
    }
    expect((await tunnel(member, "GET", "/api/fs/read/own.txt", undefined, at(own))).status).toBe(
      200,
    );
    expect(
      (await tunnel(member, "GET", "/api/fs/list", undefined, { ...at(own), path: "links" }))
        .status,
    ).toBe(200);
  }, 60_000);
});

describe("the maintainer's own connection", () => {
  test("keeps git, the daemon and every folder, links and attachments as before", async () => {
    const { owner, own, other, outside } = home;
    const calls = [
      owner.getGitStatus(own),
      owner.getGitStatus(other),
      owner.listDaemonLogs(),
      owner.getDaemonConfig(),
      owner.listDirectory(own, "."),
      owner.listDirectory(join(own, "files"), "."),
      owner.requestDownloadToken(other, "secret.txt"),
      owner.createDirectory({ cwd: other, parentPath: ".", name: "made" }),
      tunnel(owner, "GET", "/api/location", undefined, at(other)),
      session(owner, join(other, "sub")),
    ];
    expect(await Promise.all(calls.map(outcome))).toEqual(calls.map(() => "allowed"));
    const id = await session(owner, other);
    expect((await prompt(owner, id, `file://${outside}`)).status).toBe(200);
    // The tunnel still hides another person's agent from the maintainer, as before.
    expect(await outcome(tunnel(owner, "GET", "/api/location", undefined, at(own)))).toBe(
      "permission_denied",
    );
  }, 60_000);
});

// The app's own path (packages/app/src/trustme/genui/ticks.ts): the RPC, the broadcast, and the message read that a
// restarted app draws the checklist from.
describe("a tick on a checklist an agent drew", () => {
  const PART = "call_shopping";
  const KEY = "/items/~id=milk/done";

  /** Robin's chat with a drawn checklist in it. */
  async function checklist() {
    const { member, own, service } = home;
    const id = await session(member, own);
    await tunnel(member, "POST", `/api/session/${id}/prompt`, { id: messageId(), text: "list" });
    await service.client.experimental.session.wait({ sessionID: id });
    const chat = await service.client.experimental.session.export({ sessionID: id });
    const answer = chat.messages.find((message) => message.type === "assistant");
    if (!answer) throw new Error("No answer to draw in");
    const content: [{ type: "text"; text: string }] = [{ type: "text", text: "drawn" }];
    const drawing = {
      type: "tool" as const,
      id: PART,
      name: "render_spec",
      state: {
        status: "completed" as const,
        input: { title: "Shopping" },
        content,
      },
      time: { created: 1, ran: 1, completed: 1 },
    };
    await service.client.session.remove({ sessionID: id });
    await service.client.experimental.session.import({
      ...chat,
      messages: [
        ...chat.messages.filter((message) => message !== answer),
        { ...answer, content: [...answer.content, drawing] },
      ],
      location: { directory: own },
    });
    return id;
  }
  const tick = (client: DaemonClient, input: unknown) =>
    client.opencode.call({
      method: "POST",
      path: "/api/rpc/opencode-improved/trustme.genui.tick",
      body: { input },
    });
  const live = (client: DaemonClient) => {
    const ready = Promise.withResolvers<void>();
    const events: { type: string; data: unknown }[] = [];
    const handle = client.opencode.events(
      { discovery: true, folders: [], sessions: [] },
      (frame) => {
        if (frame.type === "reset") ready.resolve();
        if (frame.type === "event" && frame.event.type.startsWith("trustme."))
          events.push(frame.event);
      },
    );
    return { events, ready: ready.promise, stop: () => handle.release() };
  };
  const drawn = async (client: DaemonClient, id: string) => {
    const reply = await tunnel(client, "GET", `/api/session/${id}/message`);
    const messages: unknown = field(field(reply.body, "data"), "data");
    return (Array.isArray(messages) ? messages : []).map((message) => [
      field(message, "type"),
      field(message, "metadata"),
    ]);
  };

  test("is saved, reaches the person's other device and comes back with the messages", async () => {
    const { member, phone, owner, root, service } = home;
    const id = await checklist();
    const feeds = [live(phone), live(owner)];
    await Promise.all(feeds.map((feed) => feed.ready));
    const before = await drawn(phone, id);
    const data = { sessionId: id, partId: PART, key: KEY, checked: true };
    const saved = await tick(member, data);
    expect([saved.status, saved.body]).toMatchObject([200, { data: { output: { ok: true } } }]);
    await eventually(() => feeds[0].events.length > 0);
    expect(feeds[0].events[0]).toMatchObject({ type: "trustme.genui.ticked", data });
    // Alex can't see Robin's agent, so hears nothing: a later event of Alex's own arrives first.
    const other = await session(owner, home.other);
    await tick(owner, { ...data, sessionId: other });
    await eventually(() => feeds[1].events.length > 0);
    expect(feeds[1].events.map((event) => field(event.data, "sessionId"))).toEqual([other]);

    const ticked = { trustme: { ticks: { [PART]: { [KEY]: true } } } };
    const [user, assistant] = [before.find(([type]) => type === "user")!, ["assistant", ticked]];
    expect(await drawn(phone, id)).toEqual(
      before.map((row) => (row[0] === "assistant" ? assistant : row)),
    );
    expect(field(field(user[1], "trustme"), "author")).toBe("robin");
    const messages = await service.client.session.context({ sessionID: id });
    const message = messages.find((row) => row.type === "assistant")!;
    const one = await tunnel(phone, "GET", `/api/session/${id}/message/${message.id}`);
    expect(field(field(field(one.body, "data"), "data"), "metadata")).toEqual(ticked);

    // Unticked again, and gone with its chat.
    expect((await tick(phone, { ...data, checked: false })).status).toBe(200);
    expect(await drawn(member, id)).toContainEqual([
      "assistant",
      { trustme: { ticks: { [PART]: { [KEY]: false } } } },
    ]);
    const file = join(root, "daemon", "ticks", `${id}.json`);
    expect(existsSync(file)).toBe(true);
    await service.client.session.remove({ sessionID: id });
    await eventually(() => !existsSync(file));
    for (const feed of feeds) feed.stop();
  }, 60_000);

  test("is refused to a person who can't see the agent, and when it isn't one", async () => {
    const { member, owner, root } = home;
    const id = await checklist();
    const data = { sessionId: id, partId: PART, key: KEY, checked: true };
    const gone = { status: 400, body: { data: { error: expect.stringContaining("checklist") } } };
    expect(await tick(owner, data)).toMatchObject(gone);
    // The same answer as for a chat that doesn't exist.
    const missing = { ...data, sessionId: "ses_000000000000missing" };
    expect(await tick(owner, missing)).toEqual({ ...(await tick(owner, data)) });
    for (const wrong of [
      { ...data, checked: "yes" },
      { ...data, key: "" },
      { ...data, partId: "x".repeat(257) },
      { ...data, sessionId: "../people" },
      null,
    ])
      expect((await tick(member, wrong)).status).toBe(400);
    expect(existsSync(join(root, "daemon", "ticks", `${id}.json`))).toBe(false);
  }, 60_000);
});
