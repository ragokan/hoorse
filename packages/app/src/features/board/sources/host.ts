// Which connected host reads GitHub for the Board (PLAN §1.8): the device's saved pick when it is still connected,
// else the local host when it is connected, else the first connected host.
export interface ReaderHost {
  id: string;
  local: boolean;
  connected: boolean;
}

export function chooseReaderHostId(hosts: readonly ReaderHost[], preferred: string | undefined): string | undefined {
  if (preferred && hosts.some((host) => host.id === preferred && host.connected)) return preferred;
  return hosts.find((host) => host.local && host.connected)?.id ?? hosts.find((host) => host.connected)?.id;
}
