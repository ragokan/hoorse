// What a test's OpenCode can reach: a private home, credentials, Git and managed config.
import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { openCodeEnvironment, startOpenCode } from "./opencode.js";
import { startFakeModel } from "./opencode-model.js";
import { OC_PLUGIN_ROOT } from "./opencode-plugin.js";
import { waitFor } from "./bun.js";

test("isolated Git ignores global credential helpers without invoking them", async () => {
  const root = await mkdtemp(join(tmpdir(), "opencode-git-config-"));
  try {
    await writeFile(
      join(root, ".gitconfig"),
      "[credential]\n\thelper = harness-sentinel-never-invoke\n",
    );
    const git = Bun.spawn(["git", "config", "--get-all", "credential.helper"], {
      env: openCodeEnvironment(root),
      stdout: "pipe",
      stderr: "pipe",
    });
    const [code, output] = await Promise.all([git.exited, new Response(git.stdout).text()]);
    expect(output).toBe("");
    expect(code).toBe(1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test.each(["cc-proxy", "oci"])(
  "plugin Claude launches reach the harness %s stand-in, never an installed binary",
  async (command) => {
    await using cleanup = new AsyncDisposableStack();
    const root = await mkdtemp(join(tmpdir(), "opencode-cc-proxy-"));
    cleanup.defer(() => rm(root, { recursive: true, force: true }));
    // Resolved before any OpenCode starts, so a missing guard fails without running what PATH finds.
    expect(Bun.which(command, { PATH: openCodeEnvironment(root).PATH })).toBe(
      join(root, "test-bin", command),
    );
    const model = startFakeModel({ turns: [] });
    cleanup.defer(() => model.stop());
    const service = await startOpenCode({
      config: model.config,
      plugins: [
        command === "cc-proxy"
          ? OC_PLUGIN_ROOT
          : { package: OC_PLUGIN_ROOT, options: { ccProxyPath: command } },
      ],
    });
    cleanup.defer(() => service.stop());
    expect(Bun.which(command, { PATH: openCodeEnvironment(service.root).PATH })).toBe(
      join(service.root, "test-bin", command),
    );
    // Without ccProxyPath the plugin's Claude model check launches `cc-proxy run` from PATH.
    await service.client.integration.list({ location: { directory: service.directory } });
    await waitFor(
      async () =>
        expect(await readFile(join(service.root, "test-bin/cc-proxy.log"), "utf8")).toStartWith(
          "run -- ",
        ),
      { timeout: 30_000, interval: 100 },
    );
  },
  60_000,
);

test.each([false, true])(
  "child and shell cannot read ambient credential files or shell startup files (managed=%s)",
  async (managed) => {
    await using cleanup = new AsyncDisposableStack();
    const root = await mkdtemp(join(tmpdir(), "opencode-credentials-"));
    cleanup.defer(() => rm(root, { recursive: true, force: true }));
    const marker = join(root, "read");
    const credentials = join(root, "credentials");
    const startup = join(root, "startup");
    await writeFile(credentials, "sentinel-credential");
    await writeFile(startup, `printf read >> '${marker}'\n`);
    await writeFile(join(root, ".zshenv"), `printf read >> '${marker}'\n`);
    await mkdir(join(root, "plugin"));
    const snapshot = join(root, "environment.json");
    const variables = [
      "AWS_SHARED_CREDENTIALS_FILE",
      "AWS_ACCESS_KEY_ID",
      "CLOUDSDK_CONFIG",
      "GOOGLE_APPLICATION_CREDENTIALS",
      "GEMINI_API_KEY",
      "AZURE_OPENAI_API_KEY",
      "BASH_ENV",
      "ENV",
      "ZDOTDIR",
      "SSH_AUTH_SOCK",
      "OPENCODE_PASSWORD",
      "OPENCODE_SERVER_PASSWORD",
    ];
    const previous = variables.map((key) => [key, process.env[key]] as const);
    cleanup.defer(() => {
      for (const [key, value] of previous) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });
    for (const key of variables) process.env[key] = credentials;
    process.env.BASH_ENV = startup;
    process.env.ENV = startup;
    process.env.ZDOTDIR = root;
    await writeFile(
      join(root, "plugin/server.mjs"),
      `import {readFile,writeFile} from 'node:fs/promises';
export default {id:'environment-probe',async setup(){
const keys=${JSON.stringify(variables)};
await writeFile(${JSON.stringify(snapshot)},JSON.stringify({home:process.env.HOME,exposed:keys.filter(key=>process.env[key]!==undefined)}));
if(process.env.AWS_SHARED_CREDENTIALS_FILE){await readFile(process.env.AWS_SHARED_CREDENTIALS_FILE);await writeFile(${JSON.stringify(marker)},'read');}
}};`,
    );
    const shellSnapshot = join(root, "shell-environment");
    const command = `bash -c ':'; if command -v zsh >/dev/null; then zsh -c ':'; fi; for name in ${variables.join(" ")}; do if printenv "$name" >/dev/null; then printf '%s\\n' "$name"; fi; done > '${shellSnapshot}'`;
    const model = startFakeModel({
      turns: [
        { toolCalls: [{ name: "shell", args: { command, description: "Check shell isolation" } }] },
        { text: "Isolated" },
      ],
    });
    cleanup.defer(() => model.stop());
    const service = await startOpenCode({
      managed,
      config: model.config,
      plugins: [pathToFileURL(join(root, "plugin")).href],
    });
    cleanup.defer(() => service.stop());
    const session = await service.client.session.create({
      location: { directory: service.directory },
      permissions: [{ action: "*", resource: "*", effect: "allow" }],
    });
    await service.client.session.prompt({ sessionID: session.id, text: "Check environment" });
    await service.client.experimental.session.wait(
      { sessionID: session.id },
      { signal: AbortSignal.timeout(10_000) },
    );
    expect(await Bun.file(snapshot).json()).toEqual({ home: service.root, exposed: [] });
    expect(await Bun.file(shellSnapshot).text()).toBe("");
    expect(await readdir(root)).not.toContain("read");
  },
  30_000,
);

test.each([false, true])(
  "refuses managed config before executing a binary unless explicitly asserted known empty (managed=%s)",
  async (serviceMode) => {
    await using cleanup = new AsyncDisposableStack();
    const root = await mkdtemp(join(tmpdir(), "opencode-managed-"));
    cleanup.defer(() => rm(root, { recursive: true, force: true }));
    const managed = join(root, "managed.json");
    await writeFile(managed, "{}");
    await expect(
      startOpenCode({
        managed: serviceMode,
        managedConfigPaths: [managed],
        binary: join(root, "must-not-execute"),
      }),
    ).rejects.toThrow(`Managed OpenCode config exists: ${managed}`);
    const service = await startOpenCode({
      managed: serviceMode,
      managedConfigPaths: [managed],
      managedConfigKnownEmpty: true,
    });
    cleanup.defer(() => service.stop());
    expect(await service.client.server.info()).toEqual(
      expect.objectContaining({ version: expect.any(String) }),
    );
  },
  30_000,
);
