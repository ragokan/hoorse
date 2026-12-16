import { expect, test } from "bun:test";
import { fakeOwnService } from "./fixture-own-service.js";
import { TESTED_OPENCODE_VERSION } from "../opencode-version.js";
import { ownService } from "../runtime/own-service.js";

test("a low process fetch limit leaves half its slots free during admission", async () => {
  const previousLimit = process.env.BUN_CONFIG_MAX_HTTP_REQUESTS;
  process.env.BUN_CONFIG_MAX_HTTP_REQUESTS = "8";
  const { admitNative } = await import("./local.js");
  const release = Promise.withResolvers<void>();
  const service = await fakeOwnService(() =>
    Response.json({ pid: process.pid, version: TESTED_OPENCODE_VERSION }),
  );
  let active = 0;
  let peak = 0;
  let admissions: Promise<unknown>[] = [];
  try {
    const client = await ownService();
    client.event.subscribe = async function* ({ signal }) {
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
    admissions = Array.from({ length: 12 }, () => admitNative(() => release.promise));
    await Bun.sleep(300);
    expect(peak).toBeGreaterThan(0);
    expect(peak).toBeLessThanOrEqual(4);
  } finally {
    release.resolve();
    await Promise.allSettled(admissions);
    await service.close();
    if (previousLimit === undefined) delete process.env.BUN_CONFIG_MAX_HTTP_REQUESTS;
    else process.env.BUN_CONFIG_MAX_HTTP_REQUESTS = previousLimit;
  }
}, 30_000);
