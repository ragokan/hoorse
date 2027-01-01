// The host filter pill over its HostPicker, and the host status dot (HostStatusDotSlot), shared by
// Automations, Machine, Usage and History. src/ui knows hosts only by their id and connection status.
import { signal, View } from "nsh";
import type { ColorToken } from "../text";
import { UiText } from "../text";
import { Icon } from "../icons/Icon";
import { type ComboboxOption, ComboboxPopover } from "./combobox-popover";
import { isCompact } from "../../app/platform/form-factor";
import { cx } from "./shared";
import { verticalHitSlop } from "./hit-slop";
import type { ControlSizing } from "../mobile/sizing";
import type { Edges } from "nsh";

/** The filter's "every host" value (ALL_HOSTS_OPTION_ID). */
export const ALL_HOSTS = "__all_hosts__";

/** What the dot reads of a host: its connection status (`HostStore` is one). */
export interface HostDotHost {
  /** `retry` (optional) connects an offline or failed host again when the filter opens. */
  link: { status: () => string; retry?: () => void };
}

/** What the filter reads of a host: its id and connection status (`HostStore` is one). */
export interface HostFilterHost extends HostDotHost {
  id: string;
  /** The local daemon's host (optional): listed first (`orderHostsLocalFirst`). */
  isLocal?: () => boolean;
}

export interface HostFilterProps<H extends HostFilterHost> {
  hosts: readonly H[];
  /** A host's name (`hostLabel` from features/hosts). */
  label: (host: H) => string;
  /** A host id, or `ALL_HOSTS`. */
  selectedHost: string;
  onSelectHost: (id: string) => void;
  /** The "All hosts" row first (default true). */
  includeAllHost?: boolean;
  /**
   * Bound the name to 48 pt and let it shrink to nothing, leaving the dot and the chevron, when the toolbar
   * has less room (Usage and Machine pass it on compact form factors).
   */
  compact?: boolean;
  triggerTestID?: string;
  /** The trigger's press slop: by default its 32 pt frame lifts to 44 on touch (6 a side); a caller's own value wins. */
  hitSlop?: number | Partial<Edges>;
  /** The popover's; rows are `<testID>-item-<host id>` (`-item-__all_hosts__` for All hosts). */
  testID?: string;
  /** Each row's test id by host id (`hostOptionTestID`), over the `testID` one. */
  hostOptionTestID?: (id: string) => string;
  /**
   * Opening it retries the offline and failed hosts (`link.retry`). Off by default: the feature fixtures' offline
   * hosts come online on a retry, which their offline-host checks don't expect.
   */
  retryOnOpen?: boolean;
}

/** getHostPickerLabel: "All hosts" for `ALL_HOSTS` (when offered), else the host's name, else "All hosts" / "Host". */
export function hostFilterLabel<H extends HostFilterHost>(
  hosts: readonly H[],
  label: (host: H) => string,
  value: string,
  includeAllHost: boolean,
): string {
  if (includeAllHost && value === ALL_HOSTS) return "All hosts";
  const host = hosts.find((entry) => entry.id === value);
  return host ? label(host) : includeAllHost ? "All hosts" : "Host";
}

/** orderHostsLocalFirst: the local host moves to the front; the rest keep their order. */
export function orderHostsLocalFirst<H extends HostFilterHost>(hosts: readonly H[]): readonly H[] {
  const local = hosts.findIndex((host) => host.isLocal?.() === true);
  if (local <= 0) return hosts;
  const ordered = hosts.slice();
  const [host] = ordered.splice(local, 1);
  return [host!, ...ordered];
}

/**
 * The filter pill: `surface1` with a 1 px `border`, radius md, padding 6×12, gap 6 (`surface2` hovered,
 * `surface3` pressed); the 14 pt muted `server` glyph for All hosts or the host's status dot, the label `base`
 * medium, a 14 pt muted chevron; named "Filter: <label>". It opens the non-searchable HostPicker below,
 * start-aligned: the combobox popover (`surface0`, 1 px `border`, radius 8, shadow md, rows 4 pt in, at least the
 * pill's width and at most 400 or the pill's), "All hosts" first with the 14 pt `server` glyph unless
 * `includeAllHost` is false, then each host (the local one first) with its dot; rows take the touch row height (44 on
 * touch, 36 on the Mac), padding 12×8, gap 8,
 * the chosen one checked and highlighted first; Up / Down / Return / Escape. With `retryOnOpen`, opening it
 * retries offline hosts.
 */
/** The trigger's press slop: a 32 pt trigger lifts its vertical sides to 44 on touch; a caller's own value wins. */
export function hostFilterHitSlop(hitSlop?: number | Partial<Edges>, sizing?: ControlSizing): number | Partial<Edges> {
  return hitSlop ?? verticalHitSlop(32, sizing);
}

export function HostFilter<H extends HostFilterHost>(props: HostFilterProps<H>) {
  const includeAll = () => props.includeAllHost !== false;
  const label = () => hostFilterLabel(props.hosts, props.label, props.selectedHost, includeAll());
  const selected = () => props.hosts.find((host) => host.id === props.selectedHost);
  const rowTestID = (id: string) => props.hostOptionTestID?.(id) ?? (props.testID ? `${props.testID}-item-${id}` : undefined);
  // The popup is at least as wide as its anchor (`referenceWidth`), at most 400 or the anchor's.
  const anchorWidth = signal(0);
  const options = (): ComboboxOption[] => {
    const rows: ComboboxOption[] = orderHostsLocalFirst(props.hosts).map((host) => ({
      value: host.id,
      label: props.label(host),
      leading: <HostDot host={host} />,
      testID: rowTestID(host.id),
    }));
    if (includeAll()) {
      rows.unshift({
        value: ALL_HOSTS,
        label: "All hosts",
        leading: <Icon name="server" size={14} color="foreground-muted" />,
        testID: rowTestID(ALL_HOSTS),
      });
    }
    return rows;
  };
  return (
    <ComboboxPopover
      trigger={
        <View
          class={cx("self-start", props.compact && "min-w-0 shrink flex-row")}
          onLayout={(e) => anchorWidth.set(Math.round(e.bounds.size.width))}
        >
          <View
            role="button"
            focusable
            accessibilityLabel={`Filter: ${label()}`}
            testID={props.triggerTestID}
            hitSlop={hostFilterHitSlop(props.hitSlop)}
            class={cx(
              "flex-row items-center gap-1.5 self-start rounded-(--radius-button-6) border border-border-over-page bg-surface1 px-3 py-1.5 hover:bg-surface2 active:bg-surface3",
              props.compact && "min-w-0 shrink overflow-hidden",
            )}
          >
            <If when={props.selectedHost !== ALL_HOSTS} else={<Icon name="server" size={14} color="foreground-muted" class="shrink-0" />}>
              <HostStatusDotSlot status={selected()?.link.status() ?? "connecting"} />
            </If>
            <UiText size="base" weight="medium" numberOfLines={1} class={cx(props.compact && "min-w-0 max-w-[48px] shrink")}>
              {label()}
            </UiText>
            <Icon name="chevron-down" size={14} color="foreground-muted" class="shrink-0" />
          </View>
        </View>
      }
      options={options()}
      value={props.selectedHost}
      onSelect={props.onSelectHost}
      onOpenChange={(open) => {
        // retryOfflineHosts("hosts_view") on opening.
        if (open && props.retryOnOpen) for (const host of props.hosts) if (["offline", "error"].includes(host.link.status())) host.link.retry?.();
      }}
      searchable={false}
      touchRows={isCompact()}
      placement="bottom"
      align="start"
      minWidth={anchorWidth() || undefined}
      maxWidth={Math.max(400, anchorWidth())}
      testID={props.testID}
    />
  );
}

/**
 * HostStatusDot's colour: online `status-success`, failed `status-danger`, else `foreground-muted`. Connecting is
 * neutral, as Offline (a host asleep reads Connecting until its check gives up, which is not a fault): then a 1.5 pt
 * ring with no fill in the radio's off colour, `foreground` at 30 % (`hostStatusDotRing`).
 */
export function hostStatusDotColor(status: string): ColorToken {
  if (status === "online") return "status-success";
  if (status === "error") return "status-danger";
  return "foreground-muted";
}

/** formatConnectionStatus: what the dot is called. */
export function hostStatusLabel(status: string): string {
  const labels: Record<string, string> = { online: "Online", connecting: "Connecting", offline: "Offline", error: "Error", idle: "Idle" };
  return labels[status] ?? status;
}

/** Whether the dot is the Connecting ring (1.5 pt border, no fill). */
export function hostStatusDotRing(status: string): boolean {
  return status === "connecting";
}

/** HostStatusDotSlot by status: the 8 pt dot (the ring while connecting), named by its status, centred in a 14 pt slot. */
export function HostStatusDotSlot(props: { status: string }) {
  const look = () =>
    hostStatusDotRing(props.status)
      ? "border-[1.5px] border-foreground/30"
      : `bg-${hostStatusDotColor(props.status)}`;
  return (
    <View class="h-3.5 w-3.5 shrink-0 items-center justify-center">
      <View
        class={cx("h-2 w-2 rounded-(--radius-round)", look())}
        accessibilityLabel={hostStatusLabel(props.status)}
        testID={`host-status-dot-${props.status}`}
      />
    </View>
  );
}

/** HostStatusDotSlot: the host's status dot (8 pt) in a 14 pt slot. */
export function HostDot(props: { host: HostDotHost }) {
  return <HostStatusDotSlot status={props.host.link.status()} />;
}