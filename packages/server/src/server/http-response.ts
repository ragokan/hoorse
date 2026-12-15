// Keep the download descriptor until completion or disconnect, even while the producer is silent.
export function finishHttpResponse(
  response: Response,
  signal: AbortSignal,
  cleanup: () => Promise<void>,
): Response {
  const reader = response.body?.getReader();
  let finishing: Promise<void> | undefined;
  const finish = () => {
    signal.removeEventListener("abort", aborted);
    // Cleanup after the response ended or aborted; nothing waits on it.
    return (finishing ??= cleanup().catch(() => undefined));
  };
  const aborted = () => {
    // Cleanup after the response ended or aborted; nothing waits on it.
    void reader?.cancel().catch(() => undefined);
    void finish();
  };
  signal.addEventListener("abort", aborted, { once: true });
  if (signal.aborted) aborted();
  if (!reader) {
    void finish();
    return response;
  }
  return new Response(
    new ReadableStream({
      async pull(controller) {
        try {
          const result = await reader.read();
          if (result.done) {
            await finish();
            controller.close();
          } else controller.enqueue(result.value);
        } catch (error) {
          await finish();
          controller.error(error);
        }
      },
      async cancel(reason) {
        try {
          await reader.cancel(reason);
        } finally {
          await finish();
        }
      },
    }),
    { status: response.status, statusText: response.statusText, headers: response.headers },
  );
}
