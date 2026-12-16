// The host chooser: "Which host?" before an action that needs one (the Command Center's host actions). It is the ui ComboboxPopover's anchorless dialog, a sheet on
// phones, with each host's status dot as its leading mark. On native its rows take the touch height (44 pt, with 4 pt
// margins: `touchRows`), and on native compact nothing starts highlighted (`highlightFirst`): Return still chooses the
// first host.
//
// `chooseHost(input)` lists the saved hosts (local first, `input.filter` applied): none opens Add host
// (or `onNoHosts`), one is chosen at once, more open the chooser. Up / Down move (wrapping), Return chooses,
// Escape, Close or a press on the backdrop closes. Choosing calls `onChooseHost` with the host's Core id and
// closes that request by id (so a choice that opens another chooser keeps it).
import { computed, signal, untracked } from "nsh";
import { isCompact, isNative } from "../../app";
import { useCore, type Core, type HostStore } from "../../core";
import { BookTextProvider, ComboboxPopover, type ComboboxOption } from "../../ui";
import { HostStatusDot, hostLabel, openAddHost, sortedHosts } from "../hosts";

export type HostFilter = (host: HostStore) => boolean;
export type HostChoiceHandler = (hostId: string) => void | Promise<void>;

export interface ChooseHostInput {
  /** The chooser's title (default "Choose host"). */
  title?: string;
  filter?: HostFilter;
  onChooseHost: HostChoiceHandler;
  /** With no host to choose (default: Add host). */
  onNoHosts?: () => void;
}

interface HostChoiceRequest {
  id: number;
  title: string;
  hostIds: string[];
  onChooseHost: HostChoiceHandler;
}

let nextRequestId = 1;
const request = signal<HostChoiceRequest | null>(null);

/** The open chooser's request (tracked); null while closed. */
export const hostChooserRequest = () => request();

/** Closes that request only (or any open request when `id` is omitted), so a choice that opens another keeps it. */
export function closeHostChooser(id?: number): void {
  if (id === undefined || untracked(request)?.id === id) request.set(null);
}

/**
 * useHostChooser's `chooseHost`: false when there was no host to choose (Add host opened instead),
 * true otherwise.
 */
export function chooseHost(core: Core, input: ChooseHostInput): boolean {
  const hosts = sortedHosts(core).filter(input.filter ?? (() => true));
  if (hosts.length === 0) {
    (input.onNoHosts ?? (() => openAddHost()))();
    return false;
  }
  if (hosts.length === 1) {
    void input.onChooseHost(hosts[0]!.id);
    return true;
  }
  request.set({
    id: nextRequestId++,
    title: input.title ?? "Choose host",
    hostIds: hosts.map((host) => host.id),
    onChooseHost: input.onChooseHost,
  });
  return true;
}

/** The daemon's id the source shows beside a host's name (HostProfile.serverId). */
function hostServerId(host: HostStore): string {
  return host.serverId() ?? host.id;
}

/** The one host chooser, opened by `chooseHost` from anywhere in the app (HostChooserModal). */
export function HostChooserHost() {
  const core = useCore();
  // A choice can open another chooser before the picker reports its close, so that close names the request it was for.
  let chosenId: number | undefined;
  const options = computed<ComboboxOption[]>(() => {
    const current = request();
    if (!current) return [];
    const byId = new Map(core.hosts().map((host) => [host.id, host] as const));
    return current.hostIds.flatMap((id) => {
      const host = byId.get(id);
      if (!host) return [];
      return [{ value: host.id, label: hostLabel(host), description: hostServerId(host), leading: <HostStatusDot host={host} /> }];
    });
  });
  return (
    <BookTextProvider>
      <ComboboxPopover
      open={request() !== null}
      onOpenChange={(open) => {
        if (open) return;
        const id = chosenId ?? untracked(request)?.id;
        chosenId = undefined;
        closeHostChooser(id);
      }}
      title={request()?.title ?? "Choose host"}
      dialogWidth={640}
      touchRows
      highlightFirst={!(isNative && isCompact())}
      options={options()}
      onSelect={(hostId) => {
        const current = untracked(request);
        if (!current) return;
        chosenId = current.id;
        void current.onChooseHost(hostId);
      }}
      searchPlaceholder="Search hosts..."
      searchTestID="host-chooser-search"
      emptyText="No matching hosts"
      emptyTestID="host-chooser-empty"
      optionTestID={(value) => `host-chooser-row-${value}`}
        testID="host-chooser"
      />
    </BookTextProvider>
  );
}
