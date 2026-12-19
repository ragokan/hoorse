// Dev entry for the Usage feature: the shell over the fixture Core with the ext fixtures (a
// two-account Claude pool on "studio", an offline "Build box"), with a stand-in sidebar whose footer
// rows hold `<UsageSidebarItem />` (as sidebar/components/Footer.tsx mounts it, without the rest of the
// sidebar) and a Usage button that runs `usage.open`.
//   nsh build src/features/usage/dev/Entry.tsx -o .nsh/usage-out
//   nsh test src/features/usage/dev/usage.test.tsx
// Storage "@hoorse:dev/usage-route": the route to open once started (default: none; the modal opens over it).
// Storage "@hoorse:dev/usage-open": "modal" opens the Usage modal once started.
// Storage "@hoorse:dev/usage-pool": "unsupported" (older app against new daemon: pool moved to OpenCode),
//   "unavailable" (cc-proxy not running inside OpenCode), "missing" (`not_configured`),
//   "one" (a single account) or "empty" (no accounts).
// Storage "@hoorse:dev/usage-tone": a tone preset ("low" 40, "warn" 70, "high" 92, "full" 100, "edge85", "edge86",
//   "edge59", "edge60", "edge99") or a percent used: both accounts at that percent used on both windows, state
//   limited at 100% (the usage-tone checks and frames). Default unset: the two-account fixture.
// Storage "@hoorse:dev/usage-grants": "read-only" drops `daemon.manage`.
// "Build box" stays down when the host filter retries it on opening; Storage "@hoorse:dev/usage-hosts":
//   "reconnects" lets that retry bring it online.
// Storage "@hoorse:dev/usage-opendesign": what studio's daemon answers `usage.opendesign.get`: "quota" a
//   reading (the Claude pool's fixture host has the key), "hidden" null (no OpenDesign account on the host),
//   "error" a failing read, "stale" a reading the daemon
//   marks last known (`stale: true`), "reopen" a reading that is gone from the second read on. Default "hidden".
// Storage "@hoorse:dev/usage-opencode": what `GET /api/experimental/usage/limits` answers: "go" a Go
//   reading (rolling 23%, weekly 41%), "hidden" `data: null` (no workspace), "nogo" a workspace without
//   Go, "error" every read failing, "failafter" a Go reading whose later reads fail (the last-known
//   note). Default "hidden".
// Storage "@hoorse:dev/usage-openkodo": "quota" makes the plugin's `openkodo.usage.get` answer a reading (5-hour
//   12%, weekly 28%); default unset: no key (`quota: null`).
// Storage "@hoorse:dev/usage-reads": "hold" never answers the OpenCode usage read (the modal stays
//   loading), "fail" makes every usage read fail, "partial" makes only the OpenCode usage read fail
//   while the other sources keep their settings. Default: each source's own setting.
import { effect, mount, Storage, untracked, View } from "nsh";
import { navigate, HoorseApp, route, runAction, SidebarSlot, type Route } from "../../../app";
import { createFixtureCore, FakeCallError, fixtureLink, fixtureTransport } from "../../../core/fixtures";
import { extFixture, fixtureOpenCodeLimits, fixtureOpenDesignQuota, withExtFixtures } from "../../../core/ext/fixtures";
import type { CcProxyWindow } from "@hoorse/protocol/cc-proxy";
import { IconButton } from "../../../ui";
import { registerSettingsFeature } from "../../settings";
import { registerUsageFeature, UsageSidebarItem, openUsageModal } from "..";

export const ROUTE_KEY = "@hoorse:dev/usage-route";
export const OPEN_KEY = "@hoorse:dev/usage-open";
export const POOL_KEY = "@hoorse:dev/usage-pool";
export const GRANTS_KEY = "@hoorse:dev/usage-grants";
export const HOSTS_KEY = "@hoorse:dev/usage-hosts";
export const OPENDESIGN_KEY = "@hoorse:dev/usage-opendesign";
export const OPENCODE_KEY = "@hoorse:dev/usage-opencode";
export const READS_KEY = "@hoorse:dev/usage-reads";
export const OPENKODO_KEY = "@hoorse:dev/usage-openkodo";
const TONE_KEY = "@hoorse:dev/usage-tone";
export const UNSUPPORTED = { code: "unsupported", message: "This host reads the Claude pool through OpenCode now" };

/** The named usage-tone frames the dev checks and screenshots ask for, as percent used (see TONE_KEY). */
const presetTones: Record<string, number> = { low: 40, warn: 70, high: 92, full: 100, edge85: 85, edge86: 86, edge59: 59, edge60: 60, edge99: 99 };
/** A percent used as the pool's windows carry it: a fraction, and `limited` at 100% (the cc-proxy account state). */
function toneState(used: number): { utilization: number; state: "ok" | "limited" } {
  return used >= 100 ? { utilization: 1, state: "limited" } : { utilization: used / 100, state: "ok" };
}

registerSettingsFeature();
registerUsageFeature();

/** The sidebar's footer as the sidebar feature draws it (Footer.tsx), with the Usage line mounted. */
function DevSidebar() {
  return (
    <View class="flex-1" testID="dev-usage-sidebar">
      <View class="flex-1" />
      <View class="items-center gap-[2px] px-2 py-1.5" testID="sidebar-footer-rows">
        <UsageSidebarItem />
      </View>
      <View class="border-b border-border" />
      <View class="flex-row items-center px-2 py-1.5" testID="sidebar-footer-bottom-line">
        <IconButton icon="gauge" accessibilityLabel="Usage" testID="sidebar-usage-icon" onPress={() => runAction("usage.open")} />
        <View class="flex-1" />
      </View>
    </View>
  );
}
SidebarSlot.register(() => <DevSidebar />);

function DevRouter(props: { target: Route | null; open: boolean }) {
  let done = false;
  effect(() => {
    if (done || route().kind === "startup") return;
    done = true;
    untracked(() => {
      if (props.target) navigate(props.target);
      if (props.open) openUsageModal();
    });
  });
  return null;
}

void Promise.all([
  Storage.getItem(ROUTE_KEY),
  Storage.getItem(OPEN_KEY),
  Storage.getItem(POOL_KEY),
  Storage.getItem(GRANTS_KEY),
  Storage.getItem(HOSTS_KEY),
  Storage.getItem(OPENDESIGN_KEY),
  Storage.getItem(OPENCODE_KEY),
  Storage.getItem(READS_KEY),
  Storage.getItem(TONE_KEY),
  Storage.getItem(OPENKODO_KEY),
])
  .catch(() => [null, null, null, null, null, null, null, null, null, null] as const)
  .then(([rawRoute, open, pool, grants, hosts, opendesign, opencode, reads, tone, openkodo]) => {
    let target: Route | null = null;
    try {
      if (rawRoute) target = JSON.parse(rawRoute) as Route;
    } catch {
      // keep the default
    }
    const core = createFixtureCore({ offlineHost: true });
    // Opening the host filter retries offline hosts; the fixture link would connect.
    if (hosts !== "reconnects") fixtureLink(core, "buildbox").retry = () => {};
    withExtFixtures(core);
    const fixture = extFixture(core);
    if (pool === "unsupported") fixture.daemon.quotaError = UNSUPPORTED;
    if (pool === "unavailable") fixture.daemon.quotaError = { code: "unavailable", message: "cc-proxy is unavailable on this host" };
    if (pool === "missing") fixture.daemon.quotaError = { code: "not_configured", message: "cc-proxy is not configured" };
    if (pool === "one") fixture.daemon.quota = { ...fixture.daemon.quota, accounts: fixture.daemon.quota.accounts.slice(0, 1), pool: { ...fixture.daemon.quota.pool, accounts: 1, eligible: 1, activeSessions: 1 } };
    if (pool === "empty") fixture.daemon.quota = { ...fixture.daemon.quota, accounts: [], pool: { ...fixture.daemon.quota.pool, accounts: 0, eligible: 0, activeSessions: 0, nextResetAt: null } };
    if (tone !== null) {
      // A named preset or a percent used: both Claude accounts at one percent used on every window, so the
      // pool average and each account's rows show the same figure and tone.
      const used = presetTones[tone] ?? Number(tone);
      if (Number.isFinite(used)) {
        const { utilization, state } = toneState(used);
        const at = (window: CcProxyWindow) => ({ ...window, utilization, status: state === "limited" ? "rejected" : "allowed" });
        fixture.daemon.quota = {
          ...fixture.daemon.quota,
          accounts: fixture.daemon.quota.accounts.map((account) => ({ ...account, state, eligible: state !== "limited", windows: account.windows.map(at) })),
          pool: { ...fixture.daemon.quota.pool, accounts: 2, eligible: state === "limited" ? 0 : 2 },
        };
      }
    }
    if (opendesign === "quota") fixture.daemon.opendesign = { kind: "quota", quota: fixtureOpenDesignQuota() };
    // "noreading": a quota whose weekly window has no reading (no limit), so its percent is null.
    if (opendesign === "noreading") {
      const quota = fixtureOpenDesignQuota();
      fixture.daemon.opendesign = {
        kind: "quota",
        quota: { ...quota, windows: quota.windows.map((window) => (window.durationSeconds === 604800 ? { ...window, used: 0, limit: 0, remaining: 0 } : window)) },
      };
    }
    // "stale": the daemon serves its last good reading after a failed read of the account API (`stale: true`).
    if (opendesign === "stale") fixture.daemon.opendesign = { kind: "quota", quota: { ...fixtureOpenDesignQuota(), stale: true } };
    // "reopen": the account is gone after the first read, so only a read on reopening Usage hides the card.
    if (opendesign === "reopen") {
      fixture.daemon.opendesign = { kind: "quota", quota: fixtureOpenDesignQuota() };
      const read = fixture.daemon.getOpenDesignUsage.bind(fixture.daemon);
      fixture.daemon.getOpenDesignUsage = async () => {
        const reply = await read();
        fixture.daemon.opendesign = { kind: "quota", quota: null };
        return reply;
      };
    }
    if (opendesign === "error") fixture.daemon.opendesign = "error";
    if (grants === "read-only") fixture.daemon.grants.set(fixture.daemon.grants().filter((grant) => grant !== "daemon.manage"));
    const transport = fixtureTransport(core);
    if (openkodo === "quota")
      transport.openKodoUsage = {
        rolling: { percent: 12, limited: false, resetsAt: Date.parse("2026-12-08T17:06:36Z") },
        weekly: { percent: 28, limited: false, resetsAt: Date.parse("2026-12-12T15:06:36Z") },
      };
    // OpenCode Go over the route tunnel: "go" a reading, "hidden" (default) data null, "nogo" a
    // workspace without Go, "error" every read failing, "failafter" a reading then failing reads
    // (the card keeps it with its last-known note).
    if (opencode === "go") transport.openCodeUsageLimits = fixtureOpenCodeLimits();
    else if (opencode === "nogo") {
      const limits = fixtureOpenCodeLimits();
      transport.openCodeUsageLimits = { workspace: limits.workspace, budgets: limits.budgets };
    } else if (opencode === "error") transport.openCodeUsageLimits = new Error("OpenCode usage read failed");
    else if (opencode === "failafter") {
      transport.openCodeUsageLimits = fixtureOpenCodeLimits();
      transport.addRoute((call) => {
        if (call.method !== "GET" || call.path !== "/api/experimental/usage/limits") return undefined;
        if (transport.openCodeUsageReads > 0) throw new Error("OpenCode usage read failed");
        return undefined;
      });
    }
    if (reads === "hold") {
      transport.addRoute((call) =>
        call.method === "GET" && call.path === "/api/experimental/usage/limits" ? new Promise<never>(() => {}) : undefined,
      );
    }
    if (reads === "partial") {
      transport.addRoute((call) => {
        if (call.method === "GET" && call.path === "/api/experimental/usage/limits")
          throw new FakeCallError(400, { message: "OpenCode usage read failed" }, "OpenCode usage read failed");
        return undefined;
      });
    }
    if (reads === "fail") {
      // 400s are permanent, so the failed reads stay failed: nothing retries into loading.
      transport.addRoute((call) => {
        if (call.method === "POST" && call.path === "/api/rpc/opencode-improved/ccproxy.quota.get")
          throw new FakeCallError(
            400,
            { _tag: "RpcError", message: "cc-proxy is not configured", data: { code: "not_configured" } },
            "cc-proxy is not configured",
          );
        if (call.method === "GET" && call.path === "/api/experimental/usage/limits")
          throw new FakeCallError(400, { message: "OpenCode usage read failed" }, "OpenCode usage read failed");
        return undefined;
      });
      fixture.daemon.opendesign = "error";
    }
    mount(() => (
      <HoorseApp core={core}>
        <DevRouter target={target} open={open === "modal"} />
      </HoorseApp>
    ));
  });