import { expect, test } from "bun:test";
import { faultProxy } from "./fixture-proxy.js";

test("a fault proxy answers 502 once its upstream is gone instead of failing in a later test", async () => {
  const upstream = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("up") });
  const proxy = faultProxy({ url: upstream.url.href });
  try {
    expect(await (await fetch(new URL("/ping", proxy.url))).text()).toBe("up");
    await upstream.stop(true);
    const response = await fetch(new URL("/ping", proxy.url));
    expect(response.status).toBe(502);
    await response.arrayBuffer();
  } finally {
    await proxy.close();
    await upstream.stop(true);
  }
});
