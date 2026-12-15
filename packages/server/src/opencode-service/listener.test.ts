import { existsSync } from "node:fs";
import { expect, test } from "bun:test";
import { loopbackListener } from "./listener.js";

// Only an OS with lsof at its fixed path can observe a listener.
test.skipIf(!existsSync("/usr/sbin/lsof"))(
  "names this process as the holder of a loopback port it listens on",
  async () => {
    const server = Bun.listen({
      hostname: "127.0.0.1",
      port: 0,
      socket: { data() {} },
    });
    try {
      expect(await loopbackListener(server.port)).toEqual({ pid: process.pid, command: "bun" });
    } finally {
      server.stop(true);
    }
  },
);

test.skipIf(!existsSync("/usr/sbin/lsof"))("leaves the holder of a free port unknown", async () => {
  const server = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const port = server.port;
  server.stop(true);
  expect(await loopbackListener(port)).toBeUndefined();
});
