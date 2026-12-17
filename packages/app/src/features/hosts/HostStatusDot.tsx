// An 8 pt dot, `status-success` online, `status-danger` error, `foreground-muted` offline; connecting is neutral too,
// a 1.5 pt ring in the radio's off colour (`foreground` at 30 %; a host asleep or off reads Connecting until its check
// gives up, and that is not a fault). Screen readers hear the status.
import { View } from "nsh";
import type { HostStore } from "../../core";
import { formatConnectionStatus } from "../../app";
import { hostConnectionStatus, type HostConnectionStatus } from "./model";

const DOT_CLASS: Record<HostConnectionStatus, string> = {
  online: "bg-status-success",
  connecting: "border-[1.5px] border-foreground/30",
  error: "bg-status-danger",
  offline: "bg-foreground-muted",
};

export function HostStatusDot(props: { host: HostStore | undefined; testID?: string }) {
  const status = () => hostConnectionStatus(props.host?.link.status() ?? "offline");
  return (
    <View
      accessible
      accessibilityLabel={formatConnectionStatus(status())}
      class={`size-2 rounded-(--radius-round) ${DOT_CLASS[status()]}`}
      testID={props.testID}
    />
  );
}
