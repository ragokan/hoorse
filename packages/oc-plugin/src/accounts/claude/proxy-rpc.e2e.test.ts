import { expect, test } from "bun:test";
import { isRecord } from "../../shared/record";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isRpcError } from "@opencode/client";
import { startOpenCode } from "../../../test-utils/opencode";
import { removeAfter } from "../../../test-utils/remove-after";

test("Hoorse's cc-proxy RPCs read the in-process pool and relay its events once", async () => {
  const other = await mkdtemp(join(tmpdir(), "oi-ccproxy-rpc-"));
  using _removal = removeAfter(other);
  await using service = await startOpenCode({
    plugins: [{ package: join(import.meta.dir, "fixtures/proxy-lifecycle") }],
    plain: { env: { OPENCODE_IMPROVED_CC_PROXY_OWNER: "1" } },
  });
  const call = (
    method: string,
    input: Record<string, string | number> = {},
    directory = service.directory,
  ) =>
    service.client.rpc.call({
      rpcID: "opencode-improved",
      method,
      input,
      location: { directory },
    });
  const quota = (await call("ccproxy.quota.get")).output;
  expect(quota).toMatchObject({
    accounts: [],
    pool: { accounts: 0, eligible: 0, activeSessions: 0, nextResetAt: null },
  });
  if (!isRecord(quota) || typeof quota.at !== "string") throw new Error("Missing quota timestamp");
  expect(Number.isNaN(Date.parse(quota.at))).toBe(false);

  const refused = await call("ccproxy.accounts.check", { accountID: "missing" }).catch(
    (error: unknown) => error,
  );
  expect(isRpcError(refused)).toBe(true);
  expect(refused).toMatchObject({ type: "ccproxy.unavailable", data: { code: "not_found" } });

  // A second Location registers the plugin again; the event still arrives once.
  await call("ccproxy.quota.get", {}, other);
  const signal = AbortSignal.timeout(10_000);
  const stream = service.client.event.subscribe({
    types: ["rpc.opencode-improved.ccproxy.event"],
    signal,
  });
  const event = { type: "account", accountId: "a1", state: "ok", reason: "renewed", at: 5 };
  const received: unknown[] = [];
  for await (const item of stream) {
    if (item.type === "server.connected") {
      await call("fixture.proxy.emit", event);
      setTimeout(() => void call("fixture.proxy.emit", { ...event, at: 6 }), 500);
      continue;
    }
    received.push(item.data);
    if (isRecord(item.data) && item.data.at === 6) break;
  }
  expect(received).toEqual([event, { ...event, at: 6 }]);
}, 30_000);
