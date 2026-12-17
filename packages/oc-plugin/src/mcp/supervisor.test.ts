import { afterEach, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createFolderMcp } from "./register";
import { rewriteSupervisorCommand } from "./supervisor";

const directories: string[] = [];
const savedEnv = new Map<string, string | undefined>();
afterEach(async () => {
  for (const [key, value] of savedEnv) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  savedEnv.clear();
  for (const dir of directories.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function scratch() {
  const dir = await mkdtemp(path.join(tmpdir(), "mcp-supervisor-test-"));
  directories.push(dir);
  return dir;
}

async function executable(file: string) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, "#!/bin/sh\n");
  await chmod(file, 0o755);
  return file;
}

const source = "/checkout/packages/oc-plugin/src/mcp-supervise/mcp-supervise.ts";
const sourceCommand = [
  "/Users/ragokan/.bun/bin/bun",
  "--no-env-file",
  "--config=/dev/null",
  source,
  "cua-driver",
  "mcp",
];

test("resolves the binary installed next to hoorse and drops bun flags", async () => {
  const home = await scratch();
  const binary = await executable(path.join(home, ".local", "bin", "mcp-supervise"));
  const choice = rewriteSupervisorCommand(
    { type: "local", command: sourceCommand },
    { env: {}, home, platform: "darwin", arch: "arm64" },
  );
  expect(choice.changed).toBe(true);
  expect(choice.used).toBe("binary");
  expect(choice.binary).toBe(binary);
  expect(choice.command).toEqual([binary, "cua-driver", "mcp"]);
});

test("prefers the checkout artifacts binary when no installed helper exists", async () => {
  const home = await scratch();
  const checkout = await scratch();
  const script = path.join(checkout, "packages/oc-plugin/src/mcp-supervise/mcp-supervise.ts");
  const binary = await executable(path.join(checkout, "artifacts", "mcp-supervise-darwin-arm64"));
  const choice = rewriteSupervisorCommand(
    { type: "local", command: ["bun", "--no-env-file", script, "cua-driver", "mcp"] },
    { env: {}, home, applicationRoots: [], platform: "darwin", arch: "arm64" },
  );
  expect(choice.changed).toBe(true);
  expect(choice.used).toBe("binary");
  expect(choice.command).toEqual([binary, "cua-driver", "mcp"]);
});

test("an explicit override is authoritative and a missing binary falls back to bun source", async () => {
  const home = await scratch();
  const installed = await executable(path.join(home, ".local", "bin", "mcp-supervise"));
  const override = await executable(path.join(home, "override", "mcp-supervise"));
  const found = rewriteSupervisorCommand(
    { type: "local", command: sourceCommand },
    { env: { HOORSE_MCP_SUPERVISE_BINARY: override }, home, platform: "darwin", arch: "arm64" },
  );
  expect(found.command).toEqual([override, "cua-driver", "mcp"]);
  expect(found.binary).toBe(override);
  expect(installed).not.toBe(override);

  const missing = rewriteSupervisorCommand(
    { type: "local", command: sourceCommand },
    {
      env: { HOORSE_MCP_SUPERVISE_BINARY: path.join(home, "missing", "mcp-supervise") },
      home,
      platform: "darwin",
      arch: "arm64",
    },
  );
  expect(missing.changed).toBe(false);
  expect(missing.used).toBe("source");
  expect(missing.source).toBe(source);
  expect(missing.command).toEqual(sourceCommand);
});

test("leaves non-supervisor commands and non-executable candidates unchanged", async () => {
  const home = await scratch();
  const notExecutable = path.join(home, ".local", "bin", "mcp-supervise");
  await mkdir(path.dirname(notExecutable), { recursive: true });
  await writeFile(notExecutable, "not executable");

  const fallback = rewriteSupervisorCommand(
    { type: "local", command: sourceCommand },
    { env: {}, home, applicationRoots: [], platform: "darwin", arch: "arm64" },
  );
  expect(fallback.changed).toBe(false);
  expect(fallback.used).toBe("source");
  expect(fallback.command).toEqual(sourceCommand);

  const other = ["/usr/bin/node", "server.js"];
  expect(rewriteSupervisorCommand({ type: "local", command: other }, { env: {}, home })).toEqual({
    changed: false,
    command: other,
    used: "none",
  });
  const remote = ["bun", source];
  expect(rewriteSupervisorCommand({ type: "remote", command: remote })).toEqual({
    changed: false,
    command: remote,
    used: "none",
  });
});

async function transformCommand(command: string[], binary: string) {
  const previous = process.env.HOORSE_MCP_SUPERVISE_BINARY;
  savedEnv.set("HOORSE_MCP_SUPERVISE_BINARY", previous);
  process.env.HOORSE_MCP_SUPERVISE_BINARY = binary;
  const directory = await realpath(await scratch());
  const saved = new Map<string, unknown>();
  const config: { type: string; command: string[]; disabled?: boolean } = {
    type: "local",
    command: [...command],
  };
  const updated: { type: string; command: string[] }[] = [];
  const logs: string[] = [];
  const originalInfo = console.info;
  console.info = (...args: unknown[]) => void logs.push(args.map(String).join(" "));
  let folder: Awaited<ReturnType<typeof createFolderMcp>> | undefined;
  try {
    folder = await createFolderMcp({
      location: { directory },
      storage: {
        scan: async () => ({ entries: [] }),
        get: async (key: string) => saved.get(key),
        set: async (key: string, value: unknown) => {
          saved.set(key, value);
        },
        remove: async (key: string) => {
          saved.delete(key);
        },
      },
      mcp: {
        transform: async (apply: (editor: unknown) => void) =>
          apply({
            list: () => [["cua", config]],
            get: (name: string) => (name === "cua" ? config : undefined),
            set: () => {},
            remove: () => {},
            update: (
              _name: string,
              update: (draft: { type?: unknown; command?: unknown; disabled?: boolean }) => void,
            ) => {
              update(config);
              updated.push({ type: config.type, command: [...config.command] });
            },
          }),
        list: async () => ({ data: [] }),
        reload: async () => {},
      },
    } as unknown as Parameters<typeof createFolderMcp>[0]);
    return { updated, config, logs };
  } finally {
    console.info = originalInfo;
    folder?.close();
  }
}

test("the MCP folder transform rewrites a supervisor command to the compiled binary and logs it", async () => {
  const home = await scratch();
  const binary = await executable(path.join(home, "mcp-supervise"));
  const { config, updated, logs } = await transformCommand(sourceCommand, binary);
  expect(config.command).toEqual([binary, "cua-driver", "mcp"]);
  expect(updated).toEqual([{ type: "local", command: [binary, "cua-driver", "mcp"] }]);
  expect(logs.join("\n")).toContain(`[mcp-supervise] cua: using binary ${binary}`);
});

test("the MCP folder transform keeps the bun source command and logs the fallback when the binary is missing", async () => {
  const home = await scratch();
  const binary = path.join(home, "absent", "mcp-supervise");
  const { config, updated, logs } = await transformCommand(sourceCommand, binary);
  expect(config.command).toEqual(sourceCommand);
  expect(updated).toEqual([]);
  expect(logs.join("\n")).toContain(
    `[mcp-supervise] cua: using source fallback ${source} (binary missing)`,
  );
});
