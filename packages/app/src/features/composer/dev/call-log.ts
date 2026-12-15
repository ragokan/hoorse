import type { App } from "nsh/test";

interface Call {
  method: string;
  path: string;
  query?: Record<string, string>;
  body?: Record<string, unknown>;
}

/** Reads the daemon calls a dev Entry records into Storage under `key` (the composer's by default). */
export function callLog(key = "@hoorse:dev/composer-calls") {
  const calls = (app: App): Call[] => JSON.parse(app.storage()[key] ?? "[]") as Call[];
  const find = (app: App, method: string, path: string | RegExp) =>
    calls(app).filter((call) => call.method === method && (typeof path === "string" ? call.path === path : path.test(call.path)));
  async function waitForCall(app: App, method: string, path: string | RegExp, count = 1) {
    await app.waitUntil(() => find(app, method, path).length >= count);
    return find(app, method, path).at(-1)!;
  }
  return { calls, find, waitForCall };
}
