import { createTestHoorseDaemon, type TestHoorseDaemon } from "./hoorse-daemon.js";
import { DaemonClient } from "@hoorse/client/internal/daemon-client";
export interface DaemonTestContext {
  daemon: TestHoorseDaemon;
  client: DaemonClient;
  cleanup(): Promise<void>;
}
export async function createDaemonTestContext(
  options?: Parameters<typeof createTestHoorseDaemon>[0],
): Promise<DaemonTestContext> {
  const daemon = await createTestHoorseDaemon(options);
  const client = new DaemonClient({
    url: `ws://127.0.0.1:${daemon.port}/ws`,
    clientId: crypto.randomUUID(),
  });
  try {
    await client.connect();
  } catch (error) {
    await client.close();
    await daemon.close();
    throw error;
  }
  return {
    daemon,
    client,
    cleanup: async () => {
      try {
        await client.close();
      } finally {
        await daemon.close();
      }
    },
  };
}
