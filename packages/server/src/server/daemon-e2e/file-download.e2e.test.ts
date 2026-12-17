import { waitFor } from "../../../../../test-utils/bun.js";
import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  writeFileSync,
  rmSync,
  realpathSync,
  renameSync,
  symlinkSync,
  unlinkSync,
} from "fs";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { get } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { tmpdir } from "os";
import path from "path";
import {
  createDaemonTestContext,
  type DaemonTestContext,
} from "../test-utils/daemon-test-context.js";

function tmpCwd(): string {
  return mkdtempSync(path.join(tmpdir(), "daemon-e2e-"));
}

// lsof reads the daemon's real open descriptors without replacing file or HTTP methods. A listing
// that failed reads as "nothing open", so anything but this process's own record throws.
function openDownloadDescriptors(filePath: string): string[] {
  const realFilePath = realpathSync(filePath);
  const listing = spawnSync("/usr/sbin/lsof", ["-nP", "-a", "-p", String(process.pid), "-Ffn"], {
    encoding: "utf8",
  });
  if (listing.error) throw listing.error;
  const lines = listing.stdout.split("\n");
  if (listing.status !== 0 || !lines.includes(`p${process.pid}`))
    throw new Error(`lsof did not list this process (exit ${listing.status}): ${listing.stderr}`);
  // Field output: the `p<pid>` record, then an `f<descriptor>` and an `n<name>` line per file.
  const descriptors: string[] = [];
  let descriptor = "";
  for (const line of lines) {
    if (line.startsWith("f")) descriptor = line.slice(1);
    else if (line === `n${realFilePath}`) descriptors.push(descriptor);
  }
  return descriptors;
}

// A loaded machine can hold the daemon's release back for seconds, so wait for it well inside the
// test's own timeout. Each lsof run blocks this process, which is also the daemon's, so poll slowly
// enough to leave the daemon time to close the file.
async function expectDownloadClosed(filePath: string): Promise<void> {
  await waitFor(
    () => {
      expect(openDownloadDescriptors(filePath)).toEqual([]);
    },
    { timeout: 15_000, interval: 100 },
  );
}

async function cancelDownloadAfterFirstChunk(url: string): Promise<void> {
  const request = get(url);
  try {
    const [response] = await once(request, "response");
    expect(response.statusCode).toBe(200);
    const [chunk] = await once(response, "data");
    expect(chunk.length).toBeGreaterThan(0);
    expect(chunk.length).toBeLessThan(64 * 1024 * 1024);
    const closed = once(response, "close");
    response.destroy();
    request.destroy();
    await closed;
  } finally {
    request.destroy();
  }
}

// Starts a download, stops reading after its first chunk for `stallMs`, then reads to the end.
async function downloadThroughStall(
  url: string,
  stallMs: number,
): Promise<{ status: number | undefined; received: number; digest: string; outcome: string }> {
  const request = get(url);
  try {
    const [response] = await once(request, "response");
    const digest = createHash("sha256");
    let received = 0;
    response.on("data", (chunk: Buffer) => {
      digest.update(chunk);
      received += chunk.length;
    });
    const completed = once(response, "end").then(
      () => "complete",
      (error: Error) => `failed after ${received} bytes: ${error.message}`,
    );
    await once(response, "data");
    response.pause();
    await delay(stallMs);
    response.resume();
    const outcome = await completed;
    return { status: response.statusCode, received, digest: digest.digest("hex"), outcome };
  } finally {
    request.destroy();
  }
}

// The daemon's idle timeout for this case, in seconds (httpIdleTimeoutSeconds in bootstrap.ts). The stall
// must pass it plus bootstrap.ts's four-second tick.
const IDLE_TIMEOUT_SECONDS = 2;
const IDLE_TIMEOUT_STALL_MS = 10_000;

describe("daemon E2E", () => {
  let ctx: DaemonTestContext;

  beforeEach(async () => {
    ctx = await createDaemonTestContext();
  });

  afterEach(async () => {
    await ctx.cleanup();
  }, 60000);

  describe("file download tokens", () => {
    test("releases file descriptors after repeated HTTP download cancellations", async () => {
      const directory = tmpCwd();
      const cwd = path.join(directory, "linked-files");
      symlinkSync(mkdtempSync(path.join(directory, "files-")), cwd, "dir");
      const filePath = path.join(cwd, "large.bin");
      const fileSize = 64 * 1024 * 1024;
      writeFileSync(filePath, Buffer.alloc(fileSize));
      try {
        // The observer must see a descriptor held through the symlink, then see it go.
        const held = openSync(filePath, "r");
        try {
          expect(openDownloadDescriptors(filePath)).toEqual([String(held)]);
        } finally {
          closeSync(held);
        }
        expect(openDownloadDescriptors(filePath)).toEqual([]);

        const completedToken = await ctx.client.requestDownloadToken(cwd, "large.bin");
        expect(completedToken.error).toBeNull();
        const completed = await fetch(
          `http://127.0.0.1:${ctx.daemon.port}/api/files/download?token=${completedToken.token}`,
        );
        expect(completed.status).toBe(200);
        expect((await completed.arrayBuffer()).byteLength).toBe(fileSize);
        await expectDownloadClosed(filePath);

        const headToken = await ctx.client.requestDownloadToken(cwd, "large.bin");
        const head = await fetch(
          `http://127.0.0.1:${ctx.daemon.port}/api/files/download?token=${headToken.token}`,
          { method: "HEAD" },
        );
        expect(head.status).toBe(200);
        expect(head.headers.get("content-length")).toBe(String(fileSize));
        expect((await head.arrayBuffer()).byteLength).toBe(0);
        await expectDownloadClosed(filePath);

        for (let attempt = 0; attempt < 3; attempt++) {
          const token = await ctx.client.requestDownloadToken(cwd, "large.bin");
          expect(token.error).toBeNull();
          await cancelDownloadAfterFirstChunk(
            `http://127.0.0.1:${ctx.daemon.port}/api/files/download?token=${token.token}`,
          );
          await expectDownloadClosed(filePath);
        }
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    }, 120_000);

    // The daemon's HTTP listener resets a connection with no traffic for `httpIdleTimeoutSeconds`
    // (60 by default), which can fire up to four seconds late. A phone on a bad link can stop reading for
    // longer, so /api/files/download turns the timeout off per request.
    test("a client that stops reading past Bun's idle timeout still gets every byte", async () => {
      await ctx.cleanup();
      ctx = await createDaemonTestContext({ httpIdleTimeoutSeconds: IDLE_TIMEOUT_SECONDS });
      const directory = tmpCwd();
      try {
        // Far larger than the kernel send and receive buffers (about 10 MiB on loopback), so the
        // daemon is blocked mid-write for the whole stall instead of already finished.
        const words = new Uint32Array(16 * 1024 * 1024);
        for (let index = 0; index < words.length; index++) words[index] = index;
        const content = Buffer.from(words.buffer);
        writeFileSync(path.join(directory, "slow.bin"), content);
        const expectedDigest = createHash("sha256").update(content).digest("hex");

        const token = await ctx.client.requestDownloadToken(directory, "slow.bin");
        expect(token.error).toBeNull();
        const download = await downloadThroughStall(
          `http://127.0.0.1:${ctx.daemon.port}/api/files/download?token=${token.token}`,
          IDLE_TIMEOUT_STALL_MS,
        );
        expect(download).toEqual({
          status: 200,
          received: content.length,
          digest: expectedDigest,
          outcome: "complete",
        });
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    }, 180_000);

    test("downloads ASCII and Unicode filenames in one folder", async () => {
      const cwd = tmpCwd();
      try {
        for (const { fileName, disposition } of [
          { fileName: "download.txt", disposition: 'attachment; filename="download.txt"' },
          {
            fileName: "café.txt",
            disposition: "attachment; filename=\"caf?.txt\"; filename*=UTF-8''caf%C3%A9.txt",
          },
          {
            fileName: "中文报告 (最终版).txt",
            disposition:
              "attachment; filename=\"???? (???).txt\"; filename*=UTF-8''%E4%B8%AD%E6%96%87%E6%8A%A5%E5%91%8A%20%28%E6%9C%80%E7%BB%88%E7%89%88%29.txt",
          },
        ]) {
          const filePath = path.join(cwd, fileName);
          const fileContents = `download test payload: ${fileName}`;
          writeFileSync(filePath, fileContents, "utf-8");

          const tokenResponse = await ctx.client.requestDownloadToken(cwd, fileName);

          expect(tokenResponse.error).toBeNull();
          expect(tokenResponse.token).toMatch(
            /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
          );
          expect(tokenResponse.fileName).toBe(fileName);

          const response = await fetch(
            `http://127.0.0.1:${ctx.daemon.port}/api/files/download?token=${tokenResponse.token}`,
          );

          expect(response.status).toBe(200);
          expect(response.headers.get("content-type")).toBe(tokenResponse.mimeType);
          expect(response.headers.get("content-disposition")).toBe(disposition);

          const body = await response.text();
          expect(body).toBe(fileContents);
        }
      } finally {
        rmSync(cwd, { recursive: true, force: true });
      }
    }, 60000);

    test("refuses a file replaced by a symlink after the token was issued", async () => {
      const cwd = tmpCwd();
      try {
        const original = path.join(cwd, "original.txt");
        const replacement = path.join(cwd, "replacement.txt");
        writeFileSync(original, "original");
        writeFileSync(replacement, "replacement");
        const token = await ctx.client.requestDownloadToken(cwd, "original.txt");
        expect(token.error).toBeNull();
        unlinkSync(original);
        symlinkSync(replacement, original);
        const response = await fetch(
          `http://127.0.0.1:${ctx.daemon.port}/api/files/download?token=${token.token}`,
        );
        expect(response.status).toBe(404);
        expect(await response.text()).not.toContain("replacement");
      } finally {
        rmSync(cwd, { recursive: true, force: true });
      }
    });

    test("refuses a file whose folder was replaced by a symlink after the token was issued", async () => {
      const root = tmpCwd();
      try {
        const cwd = path.join(root, "ws");
        mkdirSync(path.join(cwd, "docs"), { recursive: true });
        writeFileSync(path.join(cwd, "docs", "report.txt"), "inside workspace");
        mkdirSync(path.join(root, "outside"));
        writeFileSync(path.join(root, "outside", "report.txt"), "OUTSIDE-SECRET");
        const token = await ctx.client.requestDownloadToken(cwd, "docs/report.txt");
        expect(token.error).toBeNull();
        renameSync(path.join(cwd, "docs"), path.join(cwd, "docs-moved"));
        symlinkSync(path.join(root, "outside"), path.join(cwd, "docs"));
        const response = await fetch(
          `http://127.0.0.1:${ctx.daemon.port}/api/files/download?token=${token.token}`,
        );
        expect(response.status).toBe(404);
        expect(await response.text()).not.toContain("OUTSIDE-SECRET");
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });

    test("rejects expired token", async () => {
      await ctx.cleanup();
      ctx = await createDaemonTestContext({ downloadTokenTtlMs: 50 });

      const cwd = tmpCwd();
      try {
        writeFileSync(path.join(cwd, "expired.txt"), "expired", "utf-8");
        const tokenResponse = await ctx.client.requestDownloadToken(cwd, "expired.txt");
        expect(tokenResponse.error).toBeNull();
        expect(tokenResponse.token).toBeTruthy();
        // The token store compares expiry when the token is used, so a late wake only adds margin.
        await new Promise((resolve) => setTimeout(resolve, 150));
        const response = await fetch(
          `http://127.0.0.1:${ctx.daemon.port}/api/files/download?token=${tokenResponse.token}`,
        );
        expect(response.status).toBe(403);
      } finally {
        rmSync(cwd, { recursive: true, force: true });
      }
    }, 60000);
  });
});
