/** Waits until `condition` holds, in a test with no app open (an open app has `waitUntil`). */
export async function until(condition: () => boolean, what: string, timeout = 3000): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeout) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
