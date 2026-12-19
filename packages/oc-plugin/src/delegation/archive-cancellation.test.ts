import { expect, test } from "bun:test";
import { TESTED_OPENCODE_VERSION } from "../opencode-version.js";
import { memoryContext } from "../runtime/fixtures/storage";
import type { SessionInfo } from "@opencode/client";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { archive } from "./archive-tree";
import { locked } from "../runtime/locks";
for (const barrier of ["delegation/admission", "archive/session", "http", "info"]) {
  test(`archive cancellation leaves its pre-commit ${barrier} barrier`, async () => {
    const directory = await mkdtemp(join(tmpdir(), "archive-cancel-"));
    const previous = process.env.XDG_STATE_HOME;
    process.env.XDG_STATE_HOME = directory;
    const release = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    const inspected = Promise.withResolvers<void>();
    let infoRequests = 0;
    const target: SessionInfo = {
      id: "target",
      projectID: "project",
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created: 1, updated: 1 },
      location: { directory },
    };
    const base = memoryContext();
    const ctx = {
      ...base,
      options: {},
      storage: {
        ...base.storage,
        get: async () => "host",
        set: async () => {},
        scan: async () => ({ entries: [] }),
      },
    };
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        const path = new URL(request.url).pathname;
        if (path === "/api/info") {
          if (++infoRequests > 1 && barrier === "info") {
            entered.resolve();
            return release.promise.then(() =>
              Response.json({ pid: process.pid, version: TESTED_OPENCODE_VERSION }),
            );
          }
          return Response.json({ pid: process.pid, version: TESTED_OPENCODE_VERSION });
        }
        if (path === "/api/session") {
          inspected.resolve();
          return Response.json({ data: [], cursor: {} });
        }
        if (path === "/api/session/target" && barrier === "http") {
          entered.resolve();
          return release.promise.then(() => Response.json({ data: target }));
        }
        return Response.json({ data: target });
      },
    });
    let holding: Promise<void> | undefined;
    let outcome: Promise<unknown> | undefined;
    try {
      await mkdir(join(directory, "opencode"));
      await Bun.write(
        join(directory, "opencode/service.json"),
        JSON.stringify({ pid: process.pid, url: server.url.href }),
      );
      if (barrier !== "http" && barrier !== "info") {
        holding = locked(`${barrier}/target`, async () => {
          entered.resolve();
          await release.promise;
        });
        await entered.promise;
      }
      const abort = new AbortController();
      const reason = new Error("Archive caller canceled before commit");
      outcome = archive({
        ctx,
        target,
        signal: abort.signal,
        ...(barrier !== "info" ? { expectedTreeRevision: "inspection" } : {}),
      }).catch((error: unknown) => error);
      if (barrier === "http" || barrier === "info") {
        await Promise.race([
          entered.promise,
          outcome.then((result) => {
            throw new Error("Archive ended before reaching the cancellation barrier", {
              cause: result,
            });
          }),
        ]);
      }
      if (barrier === "delegation/admission" || barrier === "archive/session")
        await inspected.promise;
      abort.abort(reason);
      expect(await Promise.race([outcome, Bun.sleep(150).then(() => "still waiting")])).toBe(
        reason,
      );
    } finally {
      release.resolve();
      await holding;
      await outcome;
      await server.stop(true);
      if (previous === undefined) delete process.env.XDG_STATE_HOME;
      else process.env.XDG_STATE_HOME = previous;
      await rm(directory, { recursive: true, force: true });
    }
  });
}
