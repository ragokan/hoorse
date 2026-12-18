// Which host alerts this device about the Board (PLAN-v2 §1.10): only the host that reads the Board here
// (`boardReaderHost`), and only while Sources › This device › "Notify me on this device" is on (`notify`). The phone
// tells the host in `register_push_token` (`boardAlerts`), the desktop in its heartbeat (`boardNotifications`).
// Trustme has no Board.
import { trustme } from "#trustme";
import type { Core } from "../../core";
import { boardPrefs } from "../board/prefs";
import { boardReaderHost } from "../board/store";

/** Whether `hostId` alerts this device: `notify` is on and it is the device's Board reader. */
export function boardAlertsFor(input: { notify: boolean; readerHostId: string | null; hostId: string }): boolean {
  return input.notify && input.readerHostId === input.hostId;
}

/** Whether the host `hostId` alerts this device about the Board (tracked). */
export function boardAlertsOn(core: Core, hostId: string): boolean {
  if (trustme) return false;
  return boardAlertsFor({ notify: boardPrefs().notify, readerHostId: boardReaderHost(core)?.id ?? null, hostId });
}
