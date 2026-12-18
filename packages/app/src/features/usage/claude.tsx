// The Claude pool in Usage: a notice card while the pool's read failed or it has no enabled account, the pool average when it has
// several accounts, then one card per cc-proxy account (padding 16, gap 12): the header with the mark,
// "Claude", the plan badge and Refresh (the account check, `daemon.manage` only); the identity; the status
// badge and reason; Session / Weekly rows (pinnable, coloured by usage tone); active
// sessions; the freshness when stale; the check's error (`sm` `status-danger-text`).
import { signal, View } from "nsh";
import { isCompact, isNative } from "../../app";
import type { CcProxyAccount, CcProxyQuota } from "@hoorse/protocol/cc-proxy";
import {
  claudeAccountReason,
  claudePoolAccounts,
  claudePoolProblem,
  claudePoolWindow,
  claudeWindowUsed,
  formatAgo,
  pinUsageWindow,
  resolveClaudePoolAverage,
  type ReadState,
} from "../../core/ext";
import { StatusBadge, UiText, type StatusBadgeVariant } from "../../ui";
import { CardRefreshButton, Muted, UsageAveragesCard, UsageSourceIcon, usageTextStyle, UsageWindowRow, useMinuteClock } from "./parts";
import { updateUsagePreferences, usagePreferences } from "./state";

function setupMissing(error: unknown) {
  const code = error && typeof error === "object" && "code" in error ? (error as { code: unknown }).code : undefined;
  return code === "not_configured";
}

/** A host whose OpenCode has no cc-proxy configured has no Claude accounts to report. */
export function showsClaudePool(state: ReadState<CcProxyQuota>): boolean {
  return state.data !== undefined || (state.phase === "error" && !setupMissing(state.error));
}

export function ClaudePoolCard(props: {
  state: ReadState<CcProxyQuota>;
  canManage: boolean;
  onCheck: (accountID: string) => Promise<void>;
}) {
  const now = useMinuteClock();
  const quota = () => props.state.data;
  const average = () => {
    const current = quota();
    return current ? resolveClaudePoolAverage(current, usagePreferences(), now()) : null;
  };
  const problem = () => {
    const state = props.state;
    if (state.phase !== "error") return null;
    return quota() ? `${claudePoolProblem(state.error)} · Showing last known quota` : `${claudePoolProblem(state.error)} on this host`;
  };
  return (
    <If when={showsClaudePool(props.state)}>
      <View class="gap-3" testID="usage-claude-pool">
        <If when={problem() || (quota() && claudePoolAccounts(quota()!).length === 0)}>
          <View class="overflow-hidden rounded-(--radius-legacy-8) border border-border-over-page bg-surface1 p-4" testID="usage-claude-pool-notice">
            <Muted>{problem() ?? "No enabled Claude accounts"}</Muted>
          </View>
        </If>
        <If when={average() && average()!.accountCount > 1}>
          <UsageAveragesCard averages={[average()!]} />
        </If>
        <Each of={quota()?.accounts ?? []} key={(account) => account.id}>
          {(account) => (
            <ClaudeAccountCard account={account()} canManage={props.canManage} onCheck={props.onCheck} retained={props.state.phase === "error"} />
          )}
        </Each>
      </View>
    </If>
  );
}

const REFRESH_PERMISSION_REASON = "Host management permission required to refresh Claude usage";
const WINDOWS = [
  { id: "5h", label: "Session" },
  { id: "7d", label: "Weekly" },
] as const;

function accountStatus(account: CcProxyAccount): { label: string; variant: StatusBadgeVariant } | null {
  if (!account.enabled) return { label: "Disabled", variant: "muted" };
  if (account.state === "ok") return null;
  const labels = { limited: "Limited", auth_rejected: "Sign-in rejected", blocked: "Blocked", error: "Error" };
  return { label: labels[account.state], variant: account.state === "limited" ? "warning" : "error" };
}

export function accountFreshness(account: CcProxyAccount, retained: boolean, now: number) {
  const readings = account.windows.filter((reading) => WINDOWS.some(({ id }) => reading.key === id));
  const successfulAt = readings.length ? Math.min(...readings.map((reading) => Date.parse(reading.observedAt))) : null;
  const stale = retained || readings.some((reading) => !reading.fresh || now - Date.parse(reading.observedAt) > 600_000);
  const relative = formatAgo(successfulAt, now);
  return { stale, text: relative ? `${stale ? "Last updated" : "Updated"} ${relative}` : "No successful update" };
}

export function ClaudeAccountCard(props: {
  account: CcProxyAccount;
  canManage: boolean;
  onCheck: (accountID: string) => Promise<void>;
  retained: boolean;
}) {
  const now = useMinuteClock();
  const busy = signal(false);
  const error = signal<string | null>(null);
  const windows = () => WINDOWS.map(({ id, label }) => ({ id, label, reading: props.account.windows.find((reading) => reading.key === id) }));
  const freshness = () => accountFreshness(props.account, props.retained, now());
  const status = () => accountStatus(props.account);
  const reason = () => (props.account.enabled && !props.account.eligible ? claudeAccountReason(props.account.reason) : null);
  const refresh = async () => {
    if (busy() || !props.canManage) return;
    busy.set(true);
    error.set(null);
    try {
      await props.onCheck(props.account.id);
    } catch (cause) {
      error.set(cause instanceof Error ? cause.message : "Unable to refresh Claude usage");
    }
    busy.set(false);
  };
  return (
    <View class="gap-3 overflow-hidden rounded-(--radius-legacy-8) border border-border-over-page bg-surface1 p-4" testID={`usage-claude-account-${props.account.id}`}>
      <View class="flex-row items-center gap-2">
        <UsageSourceIcon sourceId="claude" size={14} />
        <UiText size="base" style={usageTextStyle()} class="shrink">
          Claude
        </UiText>
        <If when={props.account.plan}>
          <StatusBadge label={props.account.plan ?? ""} variant="muted" />
        </If>
        <View class="flex-1" />
        <CardRefreshButton
          label="Refresh Claude"
          pending={busy()}
          disabled={!props.canManage}
          tooltip={props.canManage ? freshness().text : REFRESH_PERMISSION_REASON}
          testID="usage-claude-refresh"
          onPress={() => void refresh()}
        />
      </View>
      <If when={!props.canManage}>
        <Muted testID="usage-claude-permission">{REFRESH_PERMISSION_REASON}</Muted>
      </If>
      <View class="gap-1">
        <UiText size="base" style={usageTextStyle()} class="shrink">
          {props.account.label}
        </UiText>
        <If when={props.account.email}>
          <Muted selectable>{props.account.email ?? ""}</Muted>
        </If>
      </View>
      <If when={status() || reason()}>
        <View class="items-start gap-1">
          <If when={status()}>{(current) => <StatusBadge label={current().label} variant={current().variant} />}</If>
          <If when={reason()}>
            <Muted>{reason() ?? ""}</Muted>
          </If>
        </View>
      </If>
      <View class="gap-1">
        <Each of={windows()} key={(window) => window.id}>
          {(window) => (
            <UsageWindowRow
              label={window().label}
              used={claudeWindowUsed(window().reading, now())}
              resetsAt={window().reading?.resetAt ? Date.parse(window().reading!.resetAt!) : undefined}
              retained={props.retained || window().reading?.fresh === false}
              displayAs={usagePreferences().displayAs}
              pinned={claudePoolWindow(usagePreferences()).id === window().id}
              onPin={() =>
                updateUsagePreferences((current) => pinUsageWindow({ preferences: current, pin: { sourceId: "claude", windowId: window().id } }))
              }
              pinLabel={`Pin Claude ${window().label}`}
              pinTestID={`usage-pin-claude-${window().id}`}
              resetTestID={`usage-claude-${window().id}-reset`}
            />
          )}
        </Each>
      </View>
      <If when={props.account.activeSessions > 0}>
        <Muted>{`${props.account.activeSessions} active ${props.account.activeSessions === 1 ? "session" : "sessions"}`}</Muted>
      </If>
      <If when={isNative || isCompact() || freshness().stale}>
        <Muted testID="usage-claude-freshness">{freshness().text}</Muted>
      </If>
      <If when={error()}>
        <UiText size="sm" color="status-danger-text" style={usageTextStyle()} testID="usage-claude-refresh-error">
          {error() ?? ""}
        </UiText>
      </If>
    </View>
  );
}