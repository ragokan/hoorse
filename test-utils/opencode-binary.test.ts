import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  access,
  appendFile,
  mkdir,
  mkdtemp,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  compareOpenCodeVersion,
  TESTED_OPENCODE_VERSION,
} from "../packages/protocol/src/opencode-version.js";
import { newerThanTested } from "./opencode-version.js";
import {
  installTestOpenCode,
  exportTestOpenCode,
  latestOpenCodeVersion,
  testOpenCodeVersion,
} from "./opencode-binary.js";

test("newer-version fixtures stay ahead of the tested contract", () => {
  expect(compareOpenCodeVersion(newerThanTested())).toBe("newer");
});

async function registry() {
  const root = await mkdtemp(join(tmpdir(), "opencode-registry-"));
  const cacheRoot = join(root, "cache");
  const contents = join(root, "package/bin");
  await mkdir(contents, { recursive: true });
  await writeFile(
    join(contents, "opencode"),
    `#!/bin/sh\nprintf 'opencode v${TESTED_OPENCODE_VERSION}\\n'\n`,
  );
  const archivePath = join(root, "package.tgz");
  const tar = Bun.spawn(["tar", "-czf", archivePath, "-C", root, "package"], {
    stdout: "ignore",
    stderr: "pipe",
  });
  if (await tar.exited) throw new Error(await new Response(tar.stderr).text());
  const archive = await Bun.file(archivePath).bytes();
  const integrity = `sha512-${createHash("sha512").update(archive).digest("base64")}`;
  const requests: string[] = [];
  let corrupt = false;
  let registryIntegrity: unknown = integrity;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      requests.push(path);
      if (path.endsWith(".tgz")) {
        const body = corrupt ? new Uint8Array([...archive, 0]) : archive;
        return new Response(body);
      }
      return Response.json({
        version: TESTED_OPENCODE_VERSION,
        dist: { integrity: registryIntegrity },
      });
    },
  });
  return {
    cacheRoot,
    registryURL: server.url.origin,
    requests,
    corrupt() {
      corrupt = true;
    },
    repair() {
      corrupt = false;
    },
    omitIntegrity() {
      registryIntegrity = undefined;
    },
    replaceIntegrity(value: unknown) {
      registryIntegrity = value;
    },
    async stop() {
      await server.stop(true);
      await rm(root, { recursive: true, force: true });
    },
  };
}

test("installs an exact verified npm tarball once into the versioned cache, reusable offline", async () => {
  const fixture = await registry();
  try {
    const installed = await installTestOpenCode(fixture);
    expect(installed.version).toBe(TESTED_OPENCODE_VERSION);
    expect(installed.binary).toBe(
      join(
        fixture.cacheRoot,
        TESTED_OPENCODE_VERSION,
        `${process.platform}-${process.arch}`,
        "opencode",
      ),
    );
    expect(await Bun.file(installed.binary).text()).toContain(
      `opencode v${TESTED_OPENCODE_VERSION}`,
    );
    const cached = await installTestOpenCode({
      cacheRoot: fixture.cacheRoot,
      registryURL: "http://127.0.0.1:1",
    });
    expect(cached).toEqual(installed);
    expect(fixture.requests).toEqual([
      `/@opencode%2Fcli-${process.platform}-${process.arch}/${TESTED_OPENCODE_VERSION}`,
      `/@opencode/cli-${process.platform}-${process.arch}/-/cli-${process.platform}-${process.arch}-${TESTED_OPENCODE_VERSION}.tgz`,
    ]);
    expect(await readdir(join(fixture.cacheRoot, TESTED_OPENCODE_VERSION))).toEqual([
      `${process.platform}-${process.arch}`,
    ]);
    expect((await readdir(join(installed.binary, ".."))).sort()).toEqual([
      "opencode",
      "opencode.sha512",
    ]);
  } finally {
    await fixture.stop();
  }
});

test("rejects corrupt tarballs before publication and releases the lock for a retry", async () => {
  const fixture = await registry();
  try {
    fixture.corrupt();
    await expect(installTestOpenCode(fixture)).rejects.toThrow("integrity");
    const binary = join(
      fixture.cacheRoot,
      TESTED_OPENCODE_VERSION,
      `${process.platform}-${process.arch}`,
      "opencode",
    );
    expect(
      await access(binary).then(
        () => true,
        () => false,
      ),
    ).toBe(false);
    fixture.repair();
    expect((await installTestOpenCode(fixture)).binary).toBe(binary);
  } finally {
    await fixture.stop();
  }
});

// The cache is trusted only as the verified bytes at the verified path: each change is refused.
test.each([
  [
    "tampered in place, though it still reports the tested version",
    (binary: string) => appendFile(binary, "# tampered after verified download\n"),
  ],
  [
    "replaced by a symlink to the same bytes",
    async (binary: string) => {
      const target = `${binary}.original`;
      await rename(binary, target);
      await symlink(target, binary);
    },
  ],
])("refuses a cached executable %s", async (_, change) => {
  const fixture = await registry();
  try {
    const installed = await installTestOpenCode(fixture);
    await change(installed.binary);
    await expect(installTestOpenCode(fixture)).rejects.toThrow(
      "Cached OpenCode integrity mismatch",
    );
    expect(fixture.requests).toHaveLength(2);
  } finally {
    await fixture.stop();
  }
});

test("requires registry integrity metadata", async () => {
  const fixture = await registry();
  try {
    fixture.omitIntegrity();
    await expect(installTestOpenCode(fixture)).rejects.toThrow("integrity");
    expect(fixture.requests).toHaveLength(1);
  } finally {
    await fixture.stop();
  }
});

test.each([
  ["null", null],
  ["sha256:invalid", "sha256:invalid"],
  ["sha512:abc", "sha512:abc"],
])("refuses malformed registry integrity (%s) and publishes nothing", async (_, integrity) => {
  const fixture = await registry();
  try {
    fixture.replaceIntegrity(integrity);
    await expect(installTestOpenCode(fixture)).rejects.toThrow("integrity");
    const binary = join(
      fixture.cacheRoot,
      TESTED_OPENCODE_VERSION,
      `${process.platform}-${process.arch}`,
      "opencode",
    );
    expect(
      await access(binary).then(
        () => true,
        () => false,
      ),
    ).toBe(false);
  } finally {
    await fixture.stop();
  }
});

test("parallel processes share one first-use download and see only the complete executable", async () => {
  const fixture = await registry();
  try {
    const module = fileURLToPath(new URL("./opencode-binary.ts", import.meta.url));
    const options = JSON.stringify({
      cacheRoot: fixture.cacheRoot,
      registryURL: fixture.registryURL,
    });
    const script = `import {installTestOpenCode} from ${JSON.stringify(module)}; process.stdout.write(JSON.stringify(await installTestOpenCode(${options})));`;
    const results = await Promise.all(
      Array.from({ length: 4 }, async () => {
        const child = Bun.spawn([process.execPath, "-e", script], {
          stdout: "pipe",
          stderr: "pipe",
        });
        const output = await new Response(child.stdout).text();
        const error = await new Response(child.stderr).text();
        expect({ exit: await child.exited, error }).toEqual({ exit: 0, error: "" });
        return JSON.parse(output);
      }),
    );
    expect(results.every((result) => result.binary === results[0].binary)).toBe(true);
    expect(fixture.requests.filter((path) => path.endsWith(".tgz"))).toHaveLength(1);
    expect(fixture.requests).toHaveLength(2);
    expect((await readdir(join(results[0].binary, ".."))).sort()).toEqual([
      "opencode",
      "opencode.sha512",
    ]);
  } finally {
    await fixture.stop();
  }
});

test("resolves the registry latest tag to a concrete version before installation", async () => {
  const fixture = await registry();
  try {
    expect(await latestOpenCodeVersion(fixture.registryURL)).toBe(TESTED_OPENCODE_VERSION);
    expect(fixture.requests).toEqual([
      `/@opencode%2Fcli-${process.platform}-${process.arch}/latest`,
    ]);
  } finally {
    await fixture.stop();
  }
});

test("exports the verified pinned binary and concrete version for CI even after a cache hit", async () => {
  const fixture = await registry();
  try {
    await installTestOpenCode(fixture);
    const installed = await installTestOpenCode({
      cacheRoot: fixture.cacheRoot,
      registryURL: "http://127.0.0.1:1",
    });
    const envFile = join(fixture.cacheRoot, "opencode.env");
    await exportTestOpenCode(installed, envFile);
    expect(await Bun.file(envFile).text()).toBe(
      `HOORSE_TEST_OPENCODE_BIN=${installed.binary}\nHOORSE_TEST_OPENCODE_VERSION=${TESTED_OPENCODE_VERSION}\nOPENCODE_DISABLE_AUTOUPDATE=1\n`,
    );
  } finally {
    await fixture.stop();
  }
});

test("uses the tested version by default and a concrete explicit version for the nightly run", () => {
  const previous = process.env.HOORSE_TEST_OPENCODE_VERSION;
  try {
    delete process.env.HOORSE_TEST_OPENCODE_VERSION;
    expect(testOpenCodeVersion()).toBe(TESTED_OPENCODE_VERSION);
    process.env.HOORSE_TEST_OPENCODE_VERSION = "2.3.0";
    expect(testOpenCodeVersion()).toBe("2.3.0");
    process.env.HOORSE_TEST_OPENCODE_VERSION = "latest";
    expect(() => testOpenCodeVersion()).toThrow("Invalid OpenCode version");
  } finally {
    if (previous === undefined) delete process.env.HOORSE_TEST_OPENCODE_VERSION;
    else process.env.HOORSE_TEST_OPENCODE_VERSION = previous;
  }
});
