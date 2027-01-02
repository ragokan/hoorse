import type { OpenCodeService } from "../../../test-utils/opencode";

export async function events(service: OpenCodeService) {
  const abort = new AbortController();
  const ready = Promise.withResolvers<void>();
  const received: { type: string; data: unknown }[] = [];
  const consuming = (async () => {
    for await (const event of service.client.event.subscribe({ signal: abort.signal })) {
      if (event.type === "server.connected") ready.resolve();
      received.push({ type: event.type, data: event.data });
    }
  })();
  void consuming.catch(ready.reject);
  await ready.promise;
  return {
    received,
    async [Symbol.asyncDispose]() {
      abort.abort();
      await consuming;
    },
  };
}
