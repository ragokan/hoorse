import type { OpenCodeClient } from "@opencode/client";
import { afterAll } from "bun:test";

/**
 * What a fixture needs to be shared by the cases of one test file. Starting an OpenCode service
 * costs about 1.5 s (0.3 s for the process, the rest for the plugin's first Location) and a case
 * on a running one about 0.2 s, so cases that start the same service share one boot.
 */
export interface Sharing<F, O> {
  start(options?: O): Promise<F>;
  /** Cases whose options give one key share a boot; the default is the options as JSON. */
  key?(options?: O): string;
  close(fixture: F): Promise<void>;
  /** Start the next case from a clean slate: a fresh fake model, a Location of its own. */
  reset(fixture: F): Promise<void>;
  /** Stop what the last case left running; whether the fixture is idle again. */
  quiesce(fixture: F): Promise<boolean>;
}

/**
 * `const shared = sharedPool(sharing)` once at the top of a test file; then, in a case,
 *
 *     await using service = await shared(options); // starts on first use, reset on every use
 *
 * Fixtures are keyed by their options, so cases with other options get their own boot, closed
 * after the file. A case that needs a boot of its own (restart, startup, config load, logs, a
 * fake-model gate) asks for `shared.fresh(options)`: release closes it. A case that leaves its
 * fixture busy past the release retires it, and the next case with those options boots again.
 */
export function sharedPool<F extends object, O>(sharing: Sharing<F, O>) {
  const pool = new Map<string, Promise<F>>();
  const handedOut = new WeakSet<F>();
  const retired = new WeakSet<F>();
  afterAll(async () => {
    const started = await Promise.allSettled(pool.values());
    for (const result of started)
      if (result.status === "fulfilled") await sharing.close(result.value);
  });
  async function shared(options?: O): Promise<F & AsyncDisposable> {
    const key = sharing.key ? sharing.key(options) : JSON.stringify(options ?? null);
    let started = pool.get(key);
    let fixture = started && (await started.catch(() => undefined));
    if (!fixture || retired.has(fixture)) {
      if (fixture) await sharing.close(fixture);
      started = sharing.start(options);
      pool.set(key, started);
      fixture = await started;
    }
    handedOut.add(fixture);
    await sharing.reset(fixture);
    return leased(fixture);
  }
  /** The fixture as a case holds it: leaving an `await using` scope releases it. */
  const leased = (fixture: F) =>
    Object.assign(fixture, { [Symbol.asyncDispose]: () => shared.release(fixture) });
  /** A boot of its own, for a case that cannot share; `release` closes it. */
  shared.fresh = async (options?: O) => leased(await sharing.start(options));
  /** The end of a case: stop what it left running (shared), or close the service (fresh). */
  shared.release = async (fixture: F) => {
    if (!handedOut.has(fixture)) await sharing.close(fixture);
    else if (!(await sharing.quiesce(fixture))) retired.add(fixture);
  };
  return shared;
}

/**
 * A `quiesce` for a service whose cases leave only sessions behind: stops every session and removes
 * it with its automations; whether the service is empty again.
 */
export async function removeSessions(client: OpenCodeClient) {
  const sessions = (await client.session.list({})).data;
  for (const { id } of sessions) {
    for (const row of await client.experimental.automation.list({ sessionID: id }))
      await client.experimental.automation.delete({ automationID: row.id });
    await client.session.interrupt({ sessionID: id, resume: false });
  }
  for (const { id } of sessions)
    await client.session.remove({ sessionID: id }).catch((error) => {
      // Removing a parent removed its child already.
      if (error._tag !== "SessionNotFoundError") throw error;
    });
  return (await client.session.list({})).data.length === 0;
}
