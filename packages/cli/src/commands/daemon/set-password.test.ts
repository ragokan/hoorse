import { afterEach, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { isBearerTokenValidAsync } from "@hoorse/server/auth";
import { PassThrough } from "node:stream";
import {
  hiddenLineReader,
  runSetPasswordCommand,
  setDaemonPasswordInConfig,
  type PromptPassword,
} from "./set-password.ts";

const homes: string[] = [];
afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});

async function tempHome(prefix: string): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), prefix));
  homes.push(home);
  return home;
}

function promptSequence(values: string[]): PromptPassword {
  return async () => {
    const value = values.shift();
    if (value === undefined) throw new Error("prompt called too many times");
    return value;
  };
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

test("set-password confirms normalized passwords", async () => {
  const home = await tempHome("hoorse-password-confirm-");
  await runSetPasswordCommand(
    {
      daemonTarget: { home },
      identity: { name: "hoorse", channel: "stable" } as const,
      promptPassword: promptSequence(["  shared-secret\t", "shared-secret\r\n"]),
    },
    new Command(),
  );
  const config = JSON.parse(await readFile(join(home, "config.json"), "utf8"));
  expect(
    await isBearerTokenValidAsync({
      password: config.daemon.auth.password,
      token: "shared-secret",
    }),
  ).toBe(true);
});

test("the hidden prompt carries a confirmation typed in the same chunk to the next prompt", async () => {
  const input = Object.assign(new PassThrough(), { setRawMode: () => input });
  let shown = "";
  const output = { write: (text: string) => ((shown += text), true) };
  const prompt = hiddenLineReader(input as never, output as never);
  const first = prompt("New daemon password");
  input.write("shared-secret\r\nshared-secret\r");
  expect(await first).toBe("shared-secret");
  expect(await prompt("Confirm daemon password")).toBe("shared-secret");
  expect(shown).toBe("New daemon password: \nConfirm daemon password: \n");
  expect(shown).not.toContain("shared-secret");

  const cancelled = prompt("Again");
  input.write("x\u0003ignored\r");
  expect(await cancelled).toBeNull();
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
    await expect(
      runSetPasswordCommand(
        {
          daemonTarget: { home },
          identity: { name: "hoorse", channel: "stable" } as const,
          promptPassword: promptSequence([password]),
        },
        new Command(),
      ),
    ).rejects.toMatchObject({ code: "PASSWORD_REQUIRED" });
    expect(await readFile(configPath, "utf8")).toBe(saved);
  },
);

test.each(["a".repeat(42), "a".repeat(44), "a".repeat(42) + "."])(
  "set-password accepts long values (%j)",
  async (password) => {
    const home = await tempHome("hoorse-password-shape-");
    await setDaemonPasswordInConfig(password, { home });
    const config = JSON.parse(await readFile(join(home, "config.json"), "utf8"));
    expect(
      await isBearerTokenValidAsync({ password: config.daemon.auth.password, token: password }),
    ).toBe(true);
  },
);
