// The host calls the Add project flow uses (components/add-project-flow.tsx `directoryQuery`), over core's
// HostStore (`recommendedProjectPaths`, `suggestDirectories`, `openProject`, `createProjectDirectory`). Whether a
// read can go to the host now is core's `hostReadState` (runtime/host-reads.ts `useHostReadState`): while
// reconnecting (`connecting`) directory searches wait and run once the host is `online`; `offline` / `error` shows
// "Host is not connected" without failing the search.
import { resource, signal } from "nsh";
import type { Core, HostStore } from "../../core";

/** The flow's host, or "Host is disconnected." when it has gone. */
export function flowHost(core: Core, hostId: string): HostStore {
  const host = core.host(hostId);
  if (!host) throw new Error("Host is disconnected.");
  return host;
}

/**
 * The flow's directory search (keyed by host and debounced query, no retry): `data` is the answer for the current
 * host and query (`{ query, paths }`), `fetching` while a read runs, `failed` when the last read of that search
 * failed. Disabling (e.g. while reconnecting) keeps the answer for the current search and reads nothing new;
 * enabling again when the host is back runs it.
 */
export function createDirectoryQuery() {
  let searchHost: HostStore | undefined;
  // The search being read ("" while disabled) and the one the answer must belong to, so a host or query change
  // never shows the last one's paths. Duplicate updates set the same keys and read nothing again.
  const searchKey = signal("");
  const answerKey = signal("");
  const answer = resource(
    () => searchKey() || undefined,
    async (key) => {
      if (!searchHost) throw new Error("Host is disconnected.");
      const query = key.slice(key.indexOf("\u0000") + 1);
      return { key, query, paths: await searchHost.suggestDirectories(query) };
    },
  );
  return {
    data: () => {
      const current = answer();
      return current && current.key === answerKey() ? { query: current.query, paths: current.paths } : null;
    },
    fetching: () => answer.loading(),
    failed: () => searchKey() !== "" && !answer.loading() && answer.error() != null,
    /** Points the query at `(host, query)`; disabled without an online host or outside the search pages. */
    update(host: HostStore | undefined, query: string, enabled: boolean) {
      searchHost = host;
      const key = `${host?.id ?? ""}\u0000${query}`;
      answerKey.set(key);
      searchKey.set(host && enabled ? key : "");
    },
  };
}
