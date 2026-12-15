// Test helpers for the ext suites (nsh/test has no mocks, fake timers or `test.each`).
import { test } from "nsh/test";
import { until } from "../fixtures/test-helpers";
export { until, sleep, deferred } from "../fixtures/test-helpers";
import type { Core } from "../core";
import { createFixtureCore, fixtureLink, type FakeLink } from "../fixtures";
import type { HostStore } from "../stores/host-store";
import { withExtFixtures, type ExtFixtureHost } from "./fixtures";

/** A recording function: `calls` holds each call's arguments. */
export interface Recorded<Args extends unknown[], Result> {
  (...args: Args): Result;
  calls: Args[];
}

export function fn<Args extends unknown[] = unknown[], Result = undefined>(
  impl: (...args: Args) => Result = (() => undefined) as unknown as (...args: Args) => Result,
): Recorded<Args, Result> {
  const recorded = ((...args: Args) => {
    recorded.calls.push(args);
    return impl(...args);
  }) as Recorded<Args, Result>;
  recorded.calls = [];
  return recorded;
}

/**
 * `test.each(cases)(name, body)`: one test per case; an array case is spread into `body`. The
 * name takes `%s`/`%d`/`%i`/`%j`/`%o` (next argument), `%#` (index), and `$key` (an object case's field).
 */
export function each(cases: readonly unknown[]) {
  return (name: string, body: (...args: any[]) => unknown, timeout?: number) => {
    const seen = new Set<string>();
    cases.forEach((item, index) => {
      const args = Array.isArray(item) ? item : [item];
      let next = 0;
      let title = name.replace(/%[sdifjo#%]/g, (token) => {
        if (token === "%%") return "%";
        if (token === "%#") return String(index);
        const value = args[next++];
        return token === "%j" || token === "%o" ? JSON.stringify(value) : String(value);
      });
      if (item && typeof item === "object" && !Array.isArray(item))
        title = title.replace(/\$([A-Za-z_][\w.]*)/g, (_match, key: string) =>
          String(key.split(".").reduce<any>((value, part) => value?.[part], item)),
        );
      if (seen.has(title)) title = `${title} (${index})`;
      seen.add(title);
      test(title, () => body(...args), timeout);
    });
  };
}

/** A synced fixture core with the ext fixtures on its local host. */
export async function extReady(): Promise<{ core: Core; host: HostStore; ext: ExtFixtureHost; link: FakeLink }> {
  const core = createFixtureCore({ streamDelayMs: 1 });
  const ext = withExtFixtures(core).get("local")!;
  const host = core.host("local")!;
  await until(() => host.phase() === "ready", "the fixture host to sync");
  return { core, host, ext, link: fixtureLink(core) };
}

/** Counts the plugin RPC calls of `method` a fixture transport answered. */
export function rpcCalls(ext: ExtFixtureHost, method: string): number {
  return ext.transport.calls.filter((call) => call.path === `/api/rpc/opencode-improved/${method}`).length;
}
