import { expect, test } from "bun:test";
import { fakeOwnService } from "./fixture-own-service.js";
import { TESTED_OPENCODE_VERSION } from "../opencode-version.js";
import { ownService } from "../runtime/own-service.js";
import { admitNative } from "./local.js";
import { eventually } from "../../test-utils/fixtures";

test("concurrent native admissions reserve fetch capacity", async () => {
  const release = Promise.withResolvers<void>();
  const service = await fakeOwnService(() =>
    Response.json({ pid: process.pid, version: TESTED_OPENCODE_VERSION }),
  );
  let opened = 0;
  let active = 0;
  let peak = 0;
  let admissions: Promise<unknown>[] = [];
  try {
    const client = await ownService();
    client.event.subscribe = async function* ({ signal }) {
      opened++;
      active++;
      peak = Math.max(peak, active);
      try {
        yield { type: "server.connected", data: {} };
        await new Promise<void>((resolve) => {
          if (signal?.aborted) resolve();
          else signal?.addEventListener("abort", () => resolve(), { once: true });
        });
      } finally {
        active--;
      }
    };
    admissions = Array.from({ length: 32 }, () => admitNative(() => release.promise));
    await eventually(async () => expect(opened).toBe(32));
    const waiting = new AbortController();
    const queued = admitNative(() => release.promise, waiting.signal);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(opened).toBe(32);
    waiting.abort();
    await expect(queued).rejects.toMatchObject({ name: "AbortError" });
    expect(opened).toBe(32);
    expect(peak).toBe(32);
  } finally {
    release.resolve();
    await Promise.allSettled(admissions);
    await service.close();
  }
}, 30_000);
