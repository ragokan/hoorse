import { cliIdentity } from "@hoorse/server/daemon-control";
import { test, expect } from "bun:test";
import { homedir } from "node:os";
import { environmentHome, selectDaemonTarget, describeDaemonTarget } from "./daemon-target.js";
import { resolveDaemonCredential, buildDaemonConnectionCommandError } from "./client.js";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

test("an explicit home wins over the environment's, and HOORSE_HOST selects nothing", () => {
  const env = { HOORSE_HOME: "/tmp/a", HOORSE_HOST: "unused:12345" };
  expect(selectDaemonTarget({ home: "/tmp/b" }, env)).toEqual({ home: "/tmp/b" });
  expect(selectDaemonTarget({}, env)).toEqual({ home: "/tmp/a" });
  expect(() => selectDaemonTarget({ home: " " }, env)).toThrow(
    expect.objectContaining({ code: "TARGET_INVALID" }),
  );
  expect(describeDaemonTarget({ home: "/tmp/b" })).toBe("home /tmp/b");
});

test("the beta CLI never selects production's home from the environment", () => {
  const production = { HOORSE_HOME: join(homedir(), ".hoorse") };
  const betaHome = join(homedir(), ".hoorse-beta");
  const beta = cliIdentity("/Users/owner/.local/bin/hoorse-beta");
  const stable = cliIdentity("/Users/owner/.local/bin/hoorse");
  expect([beta.channel, stable.channel]).toEqual(["beta", "stable"]);
  expect(environmentHome(production, beta)).toBe("~/.hoorse-beta");
  expect(selectDaemonTarget({}, production, beta)).toEqual({ home: betaHome });
  expect(selectDaemonTarget({}, {}, beta)).toEqual({ home: betaHome });
  // An explicit selector is still the owner's choice.
  expect(selectDaemonTarget({ home: "/tmp/b" }, production, beta)).toEqual({
    home: "/tmp/b",
  });
  // The production CLI keeps reading the environment.
  expect(selectDaemonTarget({}, { HOORSE_HOME: "/tmp/a" }, stable)).toEqual({
    home: "/tmp/a",
  });
});

test("a connection failure's advice names the CLI the program runs as", () => {
  const target = { home: "/tmp/hoorse-beta-home" } as const;
  const error = new Error("connect ECONNREFUSED");
  for (const [executable, cli] of [
    ["/usr/local/bin/hoorse", "hoorse"],
    ["/usr/local/bin/hoorse-beta", "hoorse-beta"],
  ] as const)
    expect(
      buildDaemonConnectionCommandError({ target, identity: cliIdentity(executable), error })
        .details,
    ).toBe(`Start with: ${cli} daemon start --home "/tmp/hoorse-beta-home"`);
});

test("CLI selects an explicit password before a matching local credential", async () => {
  const home = await mkdtemp(join(tmpdir(), "hoorse-cli-credential-"));
  const previousPassword = process.env.HOORSE_PASSWORD;
  delete process.env.HOORSE_PASSWORD;
  try {
    const token = "a".repeat(43);
    await writeFile(join(home, "hoorse.pid"), JSON.stringify({ listen: "127.0.0.1:3737" }));
    await writeFile(join(home, "local-credential"), token);
    expect(resolveDaemonCredential("127.0.0.1:3737", home)).toEqual({
      kind: "localCredential",
      token,
    });
    expect(resolveDaemonCredential("127.0.0.1:3738", home)).toBeNull();
    process.env.HOORSE_PASSWORD = "explicit";
    expect(resolveDaemonCredential("127.0.0.1:3737", home)).toEqual({
      kind: "password",
      password: "explicit",
    });
  } finally {
    if (previousPassword === undefined) delete process.env.HOORSE_PASSWORD;
    else process.env.HOORSE_PASSWORD = previousPassword;
    await rm(home, { recursive: true, force: true });
  }
});
