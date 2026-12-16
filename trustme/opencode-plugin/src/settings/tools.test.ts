import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { startOpenCode } from "../../../../test-utils/opencode";
import { startFakeModel } from "../../../../test-utils/opencode-model";
import { awaitLocationActivation } from "../../../../test-utils/opencode";

const plugin = pathToFileURL(join(import.meta.dir, "..", "..")).href;
const scopes = [
  "openid",
  "https://www.googleapis.com/auth/gmail.modify",
  "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/calendar.events.freebusy",
].join(" ");

let root = "";
let googleDir = "";
let ardiaBinary = "";
let ardiaCalls = "";
let googleServer: ReturnType<typeof Bun.serve>;
let googleBase = "";

const fakeArdia = (logPath: string) => `#!${process.execPath}
import { appendFileSync } from "node:fs";
const args = process.argv.slice(2);
if (args[0] === "windows") process.exit(0);
if (args[0] === "browse") process.exit(0);
if (args[0] !== "mcp") process.exit(1);
const log = (entry) => appendFileSync(${JSON.stringify(logPath)}, JSON.stringify(entry) + "\\n");
let buffer = "";
const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
for await (const chunk of process.stdin) {
  buffer += Buffer.from(chunk).toString("utf8");
  let newline = buffer.indexOf("\\n");
  while (newline >= 0) {
    const line = buffer.slice(0, newline).trim();
    buffer = buffer.slice(newline + 1);
    if (line) {
      const message = JSON.parse(line);
      if (message.method === "initialize") {
        send({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "fake-ardia", version: "1" } } });
      } else if (message.method === "tools/call") {
        const input = message.params.arguments;
        log({ tool: message.params.name, command: input.command, args: input.args });
        const text = input.command === "open" && input.args[0] === "about:blank" ? "Opened about:blank" : input.command === "read" ? "page from ardia" : "fake ardia " + input.command;
        send({ jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text }] } });
      }
    }
    newline = buffer.indexOf("\\n");
  }
}
`;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "trustme-tools-harness-"));
  googleDir = join(root, "google");
  await mkdir(join(googleDir, "tokens"), { recursive: true, mode: 0o700 });
  googleServer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/token")
        return Response.json({
          access_token: "harness-access",
          token_type: "Bearer",
          expires_in: 3600,
          scope: scopes,
        });
      if (url.pathname === "/gmail" || url.pathname === "/calendar") {
        const body = (await request.json()) as { params: { name: string } };
        const endpoint = url.pathname === "/gmail" ? "gmail" : "calendar";
        return Response.json({
          jsonrpc: "2.0",
          id: 1,
          result: { content: [{ type: "text", text: endpoint + ":" + body.params.name + ":ok" }] },
        });
      }
      return new Response("not found", { status: 404 });
    },
  });
  googleBase = "http://127.0.0.1:" + googleServer.port;
  await writeFile(
    join(googleDir, "client.json"),
    JSON.stringify({
      clientId: "harness-client",
      clientSecret: "harness-secret",
      redirectUri: "http://127.0.0.1:9/callback",
      endpoints: {
        authorize: googleBase + "/authorize",
        token: googleBase + "/token",
        revoke: googleBase + "/revoke",
        userinfo: googleBase + "/userinfo",
        gmail: googleBase + "/gmail",
        calendar: googleBase + "/calendar",
      },
    }),
    { mode: 0o600 },
  );
  for (const person of ["alex", "sam"]) {
    await writeFile(
      join(googleDir, "tokens", person + ".json"),
      JSON.stringify({
        email: person + "@example.test",
        refreshToken: person + "-refresh",
        scopes: scopes.split(" "),
        connectedAt: 1,
      }),
      { mode: 0o600 },
    );
  }
  ardiaCalls = join(root, "ardia-calls.jsonl");
  ardiaBinary = join(root, "ardia");
  await writeFile(ardiaBinary, fakeArdia(ardiaCalls), { mode: 0o700 });
  await chmod(ardiaBinary, 0o700);
  await writeFile(ardiaCalls, "");
});

afterAll(async () => {
  await googleServer.stop(true);
  await rm(root, { recursive: true, force: true });
});

test("the isolated OpenCode fake model calls every Trustme tool, and the author gate refuses non-browser turns", async () => {
  const model = startFakeModel({
    turns: [
      { toolCalls: [{ name: "gmail_search_threads", args: { query: "is:unread" } }] },
      { toolCalls: [{ name: "calendar_list_events", args: {} }] },
      { toolCalls: [{ name: "browser_act", args: { command: "read" } }] },
      {
        toolCalls: [
          { name: "message_agent", args: { to: "Post Sorter", text: "Hello from research" } },
        ],
      },
      { text: "All four tools answered." },
      { toolCalls: [{ name: "browser_act", args: { command: "read" } }] },
      { text: "The browser was refused." },
    ],
    // The target agent answers on its own model, so its turn never takes one of the sender's.
    scripts: { target: [{ text: "Message received." }] },
  });
  const service = await startOpenCode({
    config: {
      ...model.config,
      permissions: [{ action: "*", resource: "*", effect: "allow" }],
    },
    plugins: [
      {
        package: plugin,
        options: {
          root,
          browserPerson: "alex",
          ardiaBinary,
          ardiaHome: root,
        },
      },
    ],
  });
  try {
    const sender = await realpath(service.directory);
    const target = join(service.root, "agents", "post-sorter");
    await mkdir(target, { recursive: true });
    const targetDir = await realpath(target);
    const targetSession = await service.client.session.create({
      location: { directory: targetDir },
      model: { providerID: "hoorse-test", id: "target" },
    });
    await mkdir(join(root, "daemon"), { recursive: true });
    await writeFile(
      join(root, "daemon", "agents.json"),
      JSON.stringify({
        agents: {
          [targetDir]: { private: false, sharedWith: [], mainSessionId: targetSession.id },
        },
      }),
    );
    await writeFile(
      join(service.root, "config/opencode/trustme-agents.json"),
      JSON.stringify({
        agents: {
          [sender]: {
            browser: true,
            google: { gmail: true, calendar: true },
            messageAgents: [targetDir],
          },
        },
      }),
      { mode: 0o600 },
    );
    const session = await service.client.session.create({
      location: { directory: service.directory },
    });
    await awaitLocationActivation(service);

    await service.client.session.prompt({
      sessionID: session.id,
      text: "Search mail, list events, read the browser, message Post Sorter",
      metadata: { trustme: { author: "alex" } },
    });
    await service.client.experimental.session.wait({ sessionID: session.id });
    expect((await service.client.session.get({ sessionID: session.id })).outcome).toBe("succeeded");
    const context = JSON.stringify(await service.client.session.context({ sessionID: session.id }));
    expect(context).toContain("gmail:search_threads:ok");
    expect(context).toContain("calendar:list_events:ok");
    expect(context).toContain("page from ardia");
    expect(context).toContain("Sent your message to post-sorter.");

    const targetContext = JSON.stringify(
      await service.client.session.context({ sessionID: targetSession.id }),
    );
    expect(targetContext).toContain("Sent by agent ");
    expect(targetContext).toContain("Hello from research");
    expect(targetContext).not.toContain('"trustme":{"author"');

    // The target's turn runs on its own script: wait for its reply before the second session below.
    let targetText = "";
    for (let attempt = 0; attempt < 200 && !targetText.includes("Message received."); attempt++) {
      await Bun.sleep(25);
      targetText = JSON.stringify(
        await service.client.session.context({ sessionID: targetSession.id }),
      );
    }
    expect(targetText).toContain("Message received.");

    const ardiaCallLog = await readFile(ardiaCalls, "utf8");
    expect(ardiaCallLog).toContain('"command":"open"');
    expect(ardiaCallLog).toContain('"args":["about:blank"]');

    // The same tools in a turn by someone other than the browser person: Ardia refuses.
    const otherSession = await service.client.session.create({
      location: { directory: service.directory },
    });
    await service.client.session.prompt({
      sessionID: otherSession.id,
      text: "Try the browser",
      metadata: { trustme: { author: "sam" } },
    });
    await service.client.experimental.session.wait({ sessionID: otherSession.id });
    const otherContext = JSON.stringify(
      await service.client.session.context({ sessionID: otherSession.id }),
    );
    expect(otherContext).toContain("only available in turns started by the browser's owner");
  } finally {
    await service.stop();
    await model.stop();
  }
}, 120_000);
