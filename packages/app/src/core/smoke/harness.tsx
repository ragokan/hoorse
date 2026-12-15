// What the live-smoke entries share (CoreSmoke, ext/smoke/ExtSmoke): why a run ends before it reads, the
// one line the test waits on, and the throwaway core. Read-only: nothing here writes to the daemon.
import { Text, View, mount, type JSX } from "nsh";
import { CoreContext, createCore } from "../core";
import type { HostStore } from "../stores/host-store";

/** Why a run ends before reading (no local host, an unreachable daemon, a failed sync), as its report line; else null. */
export function smokeSkip(prefix: string, host: HostStore | undefined): string | null {
  if (!host) return `${prefix}_SKIP no local host entry`;
  const status = host.link.status();
  if (status === "error" || status === "offline") return `${prefix}_SKIP daemon ${status}: ${host.link.error() ?? "unreachable"}`;
  if (host.phase() === "error") return `${prefix}_FAIL sync: ${host.error()}`;
  return null;
}

/** The report line, `smoke-done` once the run has ended. */
export function SmokeLine(props: { done: boolean; text: string }) {
  return (
    <View class="flex-1 bg-background p-4 gap-2">
      <Text class="text-foreground" testID={props.done ? "smoke-done" : "smoke-pending"}>
        {props.text}
      </Text>
    </View>
  );
}

/** Mounts `Report` over a core that keeps nothing in storage (`persist: false` keeps the test's storage clean). */
export function mountSmoke(Report: () => JSX.Element) {
  mount(() => (
    <CoreContext.Provider value={createCore({ persist: false })}>
      <Report />
    </CoreContext.Provider>
  ));
}
