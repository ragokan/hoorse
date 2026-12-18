import { expect, test } from "bun:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createFolderMcp } from "./register";
import { unwrapSupervisor } from "./legacy-wrapper";

const bun = ["/Users/someone/.bun/bin/bun", "--no-env-file", "--config=/dev/null"];
const script = "/checkout/packages/oc-plugin/src/mcp-supervise/mcp-supervise.ts";

test("a local server behind the old supervisor, as source or as the compiled binary, runs directly", () => {
  const server = ["cua-driver", "mcp"];
  for (const command of [
    [...bun, script, ...server],
    ["/Users/someone/.bun/bin/bunx", script, ...server],
    ["/Applications/Hoorse Beta.app/Contents/MacOS/mcp-supervise", ...server],
    ["/Users/someone/.local/bin/mcp-supervise", ...server],
    ["artifacts/mcp-supervise-darwin-arm64", ...server],
  ])
    expect(unwrapSupervisor({ type: "local", command })).toEqual(server);
  // The server's own flags and its own bun command stay as written.
  expect(
    unwrapSupervisor({ type: "local", command: [...bun, script, ...bun, "server.ts"] }),
  ).toEqual(bun.concat("server.ts"));
});

test("any other command is left alone, and so is a wrapper with no server behind it", () => {
  const plain = ["cua-driver", "mcp"];
  expect(unwrapSupervisor({ type: "local", command: plain })).toBeUndefined();
  expect(unwrapSupervisor({ type: "local", command: [...bun, "server.ts"] })).toBeUndefined();
  // Only a bun or the supervisor itself starts the script; a path to it as a server's argument is not one.
  expect(unwrapSupervisor({ type: "local", command: ["node", script, "x"] })).toBeUndefined();
  expect(unwrapSupervisor({ type: "local", command: [...bun, script] })).toBeUndefined();
  expect(unwrapSupervisor({ type: "remote", command: [...bun, script, "x"] })).toBeUndefined();
  expect(unwrapSupervisor({ type: "local", command: [...bun, script, 1] })).toBeUndefined();
  expect(unwrapSupervisor({ type: "local" })).toBeUndefined();
});

test("the MCP folder transform starts a wrapped server directly and says so once", async () => {
  const directory = await realpath(await mkdtemp(path.join(tmpdir(), "mcp-legacy-wrapper-")));
  const read: { type: string; command: string[] }[] = [];
  const logs: string[] = [];
  const info = console.info;
  console.info = (...args: unknown[]) => void logs.push(args.map(String).join(" "));
  let folder: Awaited<ReturnType<typeof createFolderMcp>> | undefined;
  try {
    const run = {
      location: { directory },
      storage: {
        scan: async () => ({ entries: [] }),
        get: async () => undefined,
        set: async () => {},
        remove: async () => {},
      },
      mcp: {
        transform: async (apply: (editor: unknown) => void) => {
          // A reload runs the transform again over the config OpenCode reads afresh.
          for (let pass = 0; pass < 2; pass++) {
            const config = { type: "local", command: [...bun, script, "cua-driver", "mcp"] };
            read.push(config);
            apply({
              list: () => [["cua", config]],
              update: (_name: string, update: (draft: typeof config) => void) => update(config),
            });
          }
        },
        list: async () => ({ data: [] }),
        reload: async () => {},
      },
    };
    folder = await createFolderMcp(run as unknown as Parameters<typeof createFolderMcp>[0]);
    expect(read.map((config) => config.command)).toEqual([
      ["cua-driver", "mcp"],
      ["cua-driver", "mcp"],
    ]);
    expect(logs).toEqual(["[mcp] cua: mcp-supervise is gone; starting cua-driver directly"]);
  } finally {
    console.info = info;
    folder?.close();
    await rm(directory, { recursive: true, force: true });
  }
});
