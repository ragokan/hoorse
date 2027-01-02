import { afterEach, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { isBearerTokenValidAsync } from "@hoorse/server/auth";
import { runSetPasswordCommand, setDaemonPasswordInConfig } from "./set-password.ts";

const homes: string[] = [];
afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});

async function tempHome(prefix: string): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), prefix));
  homes.push(home);
  return home;
}

test("set-password trims surrounding whitespace before hashing", async () => {
  const home = await tempHome("hoorse-password-trim-");
  await setDaemonPasswordInConfig(" \tshared-secret \r\n", { home });
  const config = JSON.parse(await readFile(join(home, "config.json"), "utf8"));
  expect(
    await isBearerTokenValidAsync({
      password: config.daemon.auth.password,
      token: "shared-secret",
    }),
  ).toBe(true);
});

test("set-password refuses a terminal and names the piped form", async () => {
  const home = await tempHome("hoorse-password-tty-");
  const tty = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
  Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
  try {
    await expect(
      runSetPasswordCommand(
        { daemonTarget: { home }, identity: { name: "hoorse", channel: "stable" } as const },
        new Command(),
      ),
    ).rejects.toMatchObject({
      code: "PASSWORD_STDIN_REQUIRED",
      message: expect.stringContaining(
        `| hoorse daemon set-password --home ${JSON.stringify(home)}`,
      ),
    });
  } finally {
    if (tty) Object.defineProperty(process.stdin, "isTTY", tty);
    else delete (process.stdin as { isTTY?: boolean }).isTTY;
  }
  await expect(readFile(join(home, "config.json"), "utf8")).rejects.toThrow();
});

test.each(["", " \t\r\n"])(
  "set-password refuses blank input (%j) without changing config",
  async (password) => {
    const home = await tempHome("hoorse-password-empty-");
    const configPath = join(home, "config.json");
    const saved = JSON.stringify({ daemon: { listen: "127.0.0.1:0" } });
    await writeFile(configPath, saved);
    await expect(setDaemonPasswordInConfig(password, { home })).rejects.toMatchObject({
      code: "PASSWORD_REQUIRED",
    });
    expect(await readFile(configPath, "utf8")).toBe(saved);
  },
);
