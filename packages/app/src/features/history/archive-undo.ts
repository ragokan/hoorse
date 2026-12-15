// Archive's one toast. Every archive path (the sidebar's row menu, palette and shortcut, the session header, the
// composer's /exit and /clear, the subagents pill) calls this once the archive has landed: "Archived" with Undo.
// Undo restores each branch through History's `unarchiveBranch`, which also brings back the branch's archived
// children (archive takes the branch, so plain `unarchive` would leave them archived). The session returns to
// its status group, unpinned: OpenCode clears a session's pin and Done mark when it is archived, and a pin is not
// restored here (a re-pin is one more call, and the user's call).
import type { HostStore } from "../../core";
import { toast } from "../../ui";

export function showArchiveToast(host: HostStore, sessionIDs: readonly string[]): void {
  toast.show("Archived", {
    action: {
      label: "Undo",
      onPress: () => {
        void (async () => {
          for (const id of sessionIDs) await host.unarchiveBranch(id);
        })().catch(() => toast.error("Could not unarchive the session."));
      },
    },
  });
}
