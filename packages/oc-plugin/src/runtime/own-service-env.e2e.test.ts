import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { waitFor } from "../../test-utils/bun";
import { startOpenCode, type OpenCodeService } from "../../test-utils/opencode";
import { startFakeModel, type ModelTurn } from "../../test-utils/opencode-model";
import { testOpenCodeVersion } from "../../test-utils/opencode-binary";

// A plain `opencode serve` takes its password from the environment. The plugin removes it before
// any tool, terminal or MCP child starts. The plugin finds its server only through the registration.

const probe = path.join(import.meta.dir, "fixtures/probe");
const secrets = ["OPENCODE_PASSWORD", "OPENCODE_SERVER_PASSWORD"];

function service(server: OpenCodeService, directory = server.directory) {
  return async () =>
    (
      await server.client.rpc.call({
        rpcID: "opencode-improved",
        method: "test.service",
        input: null,
        location: { directory },
      })
    ).output;
}

test("the registration alone names the server: an inherited URL is ignored and another process is refused", async () => {
  // Same credential on both servers, so only the PID check can refuse the foreign registration.
  const password = "inherited-contract-password";
  const foreign = await startOpenCode({ password });
  const server = await startOpenCode({
    password,
    plain: { env: { OPENCODE_IMPROVED_SERVER_URL: foreign.url } },
    plugins: [probe],
  });
  try {
    expect(await service(server)()).toEqual({ version: testOpenCodeVersion(), error: null });
    await writeFile(
      path.join(server.root, "state/opencode/service.json"),
      JSON.stringify({ url: foreign.url, pid: foreign.pid, password }),
      { mode: 0o600 },
    );
    expect(await service(server)()).toEqual({ version: null, error: "service_owner_mismatch" });
  } finally {
    await server.stop();
    await foreign.stop();
  }
}, 30_000);

test("the password falls back to OPENCODE_SERVER_PASSWORD", async () => {
  const password = "legacy-name-password";
  const server = await startOpenCode({
    password,
    plain: { env: { OPENCODE_PASSWORD: undefined, OPENCODE_SERVER_PASSWORD: password } },
    plugins: [probe],
  });
  try {
    expect(await service(server)()).toEqual({ version: testOpenCodeVersion(), error: null });
  } finally {
    await server.stop();
  }
}, 30_000);

test("tools, both kinds of terminal and MCP children never inherit either password variable", async () => {
  const scratch = await mkdtemp(path.join(tmpdir(), "own-service-scrub-"));
  const turns: ModelTurn[] = [];
  const model = startFakeModel({ turns });
  const names = (kind: string) => path.join(scratch, `${kind}.names`);
  // Variable names only: a leaked password must never reach a log or a file.
  const dump = (kind: string) => `env | cut -d= -f1 > ${JSON.stringify(names(kind))}`;
  let server: OpenCodeService | undefined;
  try {
    server = await startOpenCode({
      plugins: [probe],
      config: {
        ...model.config,
        permissions: [{ action: "*", resource: "*", effect: "allow" }],
        mcp: {
          servers: {
            dump: {
              type: "local",
              command: ["sh", "-c", `${dump("mcp")}; exec sleep 30`],
              codemode: false,
              timeout: { startup: 2_000 },
            },
          },
        },
      },
      // Both password variables are present; the server itself only needs OPENCODE_PASSWORD.
      plain: { env: { OPENCODE_SERVER_PASSWORD: "legacy-name-password" } },
    });
    // The first Location load imports the plugin before its MCP children, tools or terminals start.
    expect(await service(server)()).toMatchObject({ error: null });

    const session = await server.client.session.create({
      location: { directory: server.directory },
    });
    turns.push(
      { toolCalls: [{ name: "shell", args: { command: dump("shell") } }] },
      { text: "Dumped" },
    );
    await server.client.session.prompt({ sessionID: session.id, text: "Dump the environment" });
    await server.client.experimental.session.wait({ sessionID: session.id });
    expect((await server.client.session.get({ sessionID: session.id })).outcome).toBe("succeeded");

    await server.client.pty.create({
      command: "/bin/sh",
      args: ["-c", `${dump("pty")}; sleep 1`],
      cwd: server.directory,
      location: { directory: server.directory },
    });

    await server.client.experimental.persistentPty.create({
      sessionID: session.id,
      cwd: server.directory,
      command: "/bin/sh",
      args: ["-c", `${dump("persistent")}; sleep 1`],
      title: "Scrub probe",
      env: {},
    });

    for (const kind of ["mcp", "shell", "pty", "persistent"]) {
      await waitFor(
        async () => expect((await Bun.file(names(kind)).text()).length).toBeGreaterThan(0),
        { timeout: 15_000 },
      );
      const found = (await Bun.file(names(kind)).text()).split("\n");
      // The dump ran under this server's environment (control) and carries none of the secrets.
      expect(found).toContain("PATH");
      expect({ kind, leaked: secrets.filter((secret) => found.includes(secret)) }).toEqual({
        kind,
        leaked: [],
      });
    }
  } finally {
    await server?.stop();
    await model.stop();
    await rm(scratch, { recursive: true, force: true });
  }
}, 60_000);
