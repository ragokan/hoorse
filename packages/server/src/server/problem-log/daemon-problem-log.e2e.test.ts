import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHostClient } from "@hoorse/client/node";
import { startDaemonProcess } from "../test-utils/daemon-process.js";

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).toReversed()) await close();
});

const BCRYPT_HASH = "$2b$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy";
const BEARER_TOKEN = "Bearer 9f8e7d6c5b4a39281706";

/** The daemon process as launchd starts it, so its own logger feeds the problem log. */
async function startDaemon(home: string) {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOORSE_HOME: home,
    HOORSE_LISTEN: "127.0.0.1:0",
  };
  delete env.HOORSE_PASSWORD;
  const daemon = await startDaemonProcess(env);
  cleanup.push(() => daemon.stop());
  const client = createHostClient(daemon.listen, { clientId: crypto.randomUUID() });
  cleanup.push(() => client.close());
  await client.connect();
  return { client, stop: () => daemon.stop() };
}

test("a daemon error lands in its problem log with the stack and secrets redacted, and survives a restart", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "hoorse-problem-log-"));
  cleanup.push(() => rm(home, { recursive: true, force: true }));
  const first = await startDaemon(home);

  // A missing folder reports an IO error through the daemon logger.
  const missing = path.join(home, `missing ${BEARER_TOKEN} ${BCRYPT_HASH}`);
  const result = await first.client.requestDownloadToken(missing, "missing.txt");
  expect(result.error).toBeString();
  const problem = expect.objectContaining({
    level: "error",
    source: "daemon",
    // The folder is a context field, not part of the message, so repeats group as one problem.
    message: expect.stringContaining("Failed to issue download token"),
    stack: expect.stringMatching(/\n {4}at /),
    count: 1,
  });
  const { daemon } = await first.client.listDaemonLogs();
  expect(daemon.entries).toContainEqual(problem);
  expect(JSON.stringify(daemon)).not.toContain("9f8e7d6c5b4a39281706");
  expect(JSON.stringify(daemon)).not.toContain(BCRYPT_HASH);

  await first.stop();
  const second = await startDaemon(home);
  expect((await second.client.listDaemonLogs()).daemon.entries).toContainEqual(problem);
}, 60000);
