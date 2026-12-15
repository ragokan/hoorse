// The session rename for touch layouts (session-rename/use-session-rename.tsx `modal`): where the row can't rename
// in place (iOS, Android, the compact layout), Rename opens src/ui's `RenameDialog` (components/rename-modal.tsx).
import { untracked } from "nsh";
import { errorMessage } from "../../../core";
import { RenameDialog } from "../../../ui";
import { useSidebar } from "../state";

export function SessionRenameSheet() {
  const state = useSidebar();
  const target = () => state.rename()?.sheet ?? null;
  const testID = () => `sidebar-session-rename-modal-${target()?.session.id ?? ""}`;
  return (
    <RenameDialog
      open={target() !== null}
      title="Rename session"
      initialValue={state.rename()?.initialValue ?? ""}
      placeholder="Untitled session"
      onClose={() => state.setRename(null)}
      onSubmit={async (value) => {
        const node = untracked(target);
        if (!node) return;
        const host = state.host(node);
        if (!host) throw new Error("Host is disconnected.");
        // The daemon's failures aren't always Errors: the message as the rest of the sidebar reads it.
        await host.rename(node.session.id, value.trim()).catch((err: unknown) => {
          throw new Error(errorMessage(err) || "Unable to save");
        });
      }}
      testID={testID()}
    />
  );
}
