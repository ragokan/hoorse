// Which connected host reads GitHub for the Board (PLAN §1.8, PLAN-v2 §1.16 #22): the device's saved pick when it is still
// connected, else a connected host that keeps the Board fresh in the background, else the local host when it is
// connected, else the first connected host.
export interface ReaderHost {
  id: string;
  local: boolean;
  connected: boolean;
  /** Its plugin keeps the Board fresh in the background (`board.sources.get` answered `refresh`). */
  refreshing?: boolean;
}

export function chooseReaderHostId(hosts: readonly ReaderHost[], preferred: string | undefined): string | undefined {
  if (preferred && hosts.some((host) => host.id === preferred && host.connected)) return preferred;
  return (
    hosts.find((host) => host.refreshing && host.connected)?.id ??
    hosts.find((host) => host.local && host.connected)?.id ??
    hosts.find((host) => host.connected)?.id
  );
}
