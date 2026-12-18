import { spawnTestProcess, type TestProcess } from "../../test-utils/opencode-process";

/**
 * Starts a browser under the test process guardian and returns it with its DevTools URL, once it
 * prints one. The guardian ends the browser's whole process group with the test, also when the test
 * is killed; started plain, a browser outlived its run by days. `stop()` ends it.
 */
export async function startBrowser(
  executable: string,
  args: string[],
  cwd: string,
  timeoutMs = 60_000,
): Promise<{ browser: TestProcess; devtoolsUrl: string }> {
  const browser = await spawnTestProcess(
    { binary: executable, args, stdio: false },
    { env: process.env, cwd },
  );
  let log = "";
  browser.stdout.resume();
  // Keeps draining after the DevTools line, so the browser's pipe cannot block.
  browser.stderr.on("data", (chunk: Buffer) => {
    log += chunk.toString();
  });
  // A cold Chrome start under gate load can be slow to print its DevTools line.
  const deadline = Date.now() + timeoutMs;
  let devtoolsUrl: string | undefined;
  while (!devtoolsUrl && Date.now() < deadline && browser.owner.exitCode === null) {
    devtoolsUrl = /DevTools listening on (ws:\/\/\S+)/.exec(log)?.[1];
    if (!devtoolsUrl) await Bun.sleep(50);
  }
  if (!devtoolsUrl) {
    await browser.stop();
    throw new Error(`browser did not expose DevTools: ${log.slice(-2000)}`);
  }
  return { browser, devtoolsUrl };
}
