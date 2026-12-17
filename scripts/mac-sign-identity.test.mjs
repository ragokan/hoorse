import { describe, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseFindIdentity, pickMacSignIdentity } from "./mac-sign-identity.mjs";

const DEV = "Apple Development: dev@example.com (AAAAAAAAAA)";
const OTHER_DEV = "Apple Development: other@example.com (BBBBBBBBBB)";
const DEVELOPER_ID = "Developer ID Application: Example (TEAMTEAM00)";

function identity(hash, name, notAfter) {
  return { hash: hash.repeat(40), name, notAfter: new Date(notAfter) };
}

const olderDev = identity("A", DEV, "2027-04-30");
const newerDev = identity("B", DEV, "2027-10-29");
const selfSigned = identity("C", "Local Dev", "2036-10-17");
const developerId = identity("D", DEVELOPER_ID, "2030-01-01");

test("Hoorse compiler signs and verifies with its permanent identifier and runtime entitlements", async () => {
  const root = await mkdtemp(join(tmpdir(), "hoorse-signing-contract-"));
  try {
    const bin = join(root, "bin");
    await mkdir(bin);
    const log = join(root, "codesign.jsonl");
    const signer = join(bin, "codesign");
    // build-binaries.ts compiles with the in-process Bun.build, which a `bun` stand-in on PATH
    // never reached, so the test compiled the whole daemon: a 99 MB executable that took 0.6 s
    // idle and ran past the 5 s budget in the gate's scripts run (docs/testing.md). The compiler
    // is stood in for here; scripts/smoke-binary.test.ts compiles for real.
    const compiler = join(root, "fake-compiler.ts");
    await writeFile(
      compiler,
      `Bun.build = async ({ compile }) => { await Bun.write(compile.outfile, "fake compiled executable"); return { success: true, logs: [], outputs: [], metafile: { inputs: {} } }; };\n`,
    );
    await writeFile(
      signer,
      `#!${process.execPath}\nrequire("node:fs").appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + "\\n");\n`,
    );
    await chmod(signer, 0o755);
    const output = join(root, "out");
    const child = Bun.spawn(
      [
        process.execPath,
        "--preload",
        compiler,
        new URL("./build-binaries.ts", import.meta.url).pathname,
        "darwin-arm64",
        "--ad-hoc",
      ],
      {
        env: { ...process.env, PATH: bin + ":" + process.env.PATH, HOORSE_BINARY_OUT_DIR: output },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const [stdout, stderr, exit] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect({ exit, stderr }).toEqual({ exit: 0, stderr: "" });
    expect(stdout).toContain("ad-hoc signing (no Keychain)");
    const executable = join(output, "hoorse-darwin-arm64");
    const supervisor = join(output, "mcp-supervise-darwin-arm64");
    const launcher = join(output, "claude-launcher-darwin-arm64");
    const entitlements = new URL("./daemon.entitlements.plist", import.meta.url).pathname;
    // The stand-in compiler ran, not the real one: a stand-in that goes unused fails nowhere else.
    expect(await readFile(executable, "utf8")).toBe("fake compiled executable");
    expect(await readFile(supervisor, "utf8")).toBe("fake compiled executable");
    expect(await readFile(launcher, "utf8")).toBe("fake compiled executable");
    expect(
      (await readFile(log, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line)),
    ).toEqual([
      [
        "--force",
        "--sign",
        "-",
        "--identifier",
        "com.ragokan.hoorse.daemon",
        "--options",
        "runtime",
        "--entitlements",
        entitlements,
        executable,
      ],
      ["--verify", "--strict", executable],
      [
        "--force",
        "--sign",
        "-",
        "--identifier",
        "com.ragokan.hoorse.mcp-supervise",
        "--options",
        "runtime",
        "--entitlements",
        entitlements,
        supervisor,
      ],
      ["--verify", "--strict", supervisor],
      [
        "--force",
        "--sign",
        "-",
        "--identifier",
        "com.ragokan.hoorse.claude-launcher",
        "--options",
        "runtime",
        "--entitlements",
        entitlements,
        launcher,
      ],
      ["--verify", "--strict", launcher],
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

describe("parseFindIdentity", () => {
  test("reads hash and name, skipping the count line", () => {
    const output = `  1) ${"A".repeat(40)} "${DEV}"\n  2) ${"B".repeat(40)} "Local Dev"\n     2 valid identities found\n`;
    expect(parseFindIdentity(output)).toEqual([
      { hash: "A".repeat(40), name: DEV },
      { hash: "B".repeat(40), name: "Local Dev" },
    ]);
  });
});

describe("pickMacSignIdentity", () => {
  test("prefers Developer ID Application over Apple Development", () => {
    expect(pickMacSignIdentity([newerDev, developerId, selfSigned], undefined)).toBe(developerId);
  });

  test("of a renewed certificate beside the old one, picks the one that expires last", () => {
    expect(pickMacSignIdentity([newerDev, olderDev, selfSigned], undefined)).toBe(newerDev);
    expect(pickMacSignIdentity([olderDev, newerDev], undefined)).toBe(newerDev);
  });

  test("never picks a self-signed or other identity on its own", () => {
    expect(() => pickMacSignIdentity([selfSigned], undefined)).toThrow(
      /no Developer ID Application or Apple Development identity/,
    );
    expect(() => pickMacSignIdentity([], "")).toThrow(/HOORSE_MAC_SIGN_IDENTITY/);
  });

  test("stops when two different names of the chosen type exist", () => {
    const other = identity("E", OTHER_DEV, "2028-01-01");
    expect(() => pickMacSignIdentity([newerDev, other], undefined)).toThrow(
      /2 Apple Development identities.*set HOORSE_MAC_SIGN_IDENTITY/,
    );
  });

  test("the override takes a SHA-1, in either case", () => {
    expect(pickMacSignIdentity([newerDev, olderDev], olderDev.hash)).toBe(olderDev);
    expect(pickMacSignIdentity([newerDev, olderDev], olderDev.hash.toLowerCase())).toBe(olderDev);
  });

  test("the override takes a name or part of one", () => {
    expect(pickMacSignIdentity([developerId, selfSigned], "Local")).toBe(selfSigned);
    expect(pickMacSignIdentity([developerId, olderDev, newerDev], "dev@example.com")).toBe(
      newerDev,
    );
  });

  test("an override that matches nothing or several names fails", () => {
    expect(() => pickMacSignIdentity([newerDev], "nobody")).toThrow(/matches no valid/);
    expect(() => pickMacSignIdentity([newerDev, developerId, selfSigned], "e")).toThrow(
      /matches 3 identities/,
    );
  });
});
