// The agent's Files dialog: the agent's folder as Hoorse's read-only explorer (folders, previews of images and text,
// downloads). A file opens inside the dialog with a back button; nothing here creates, renames or deletes.
import { signal, View } from "nsh";
import { FileExplorerPane, FilePane } from "../../features/files";
import type { HostStore } from "../../core";
import { Dialog, IconButton } from "../../ui";
import { folderName } from "./model";

export interface FilesDialogProps {
  host: HostStore;
  directory: string;
  open: () => boolean;
  onClose: () => void;
  onDismiss: () => void;
}

export function FilesDialog(props: FilesDialogProps) {
  const openPath = signal<string | null>(null);
  const scope = () => ({ hostId: props.host.id, folder: props.directory, sessionId: null });
  const close = () => {
    openPath.set(null);
    props.onClose();
  };
  return (
    <Dialog
      open={props.open()}
      onClose={close}
      onDismiss={() => {
        openPath.set(null);
        props.onDismiss();
      }}
      title={openPath() ? folderFileName(openPath()!) : "Files"}
      subtitle={folderName(props.directory)}
      actions={
        openPath() ? (
          <IconButton icon="chevron-left" accessibilityLabel="Back to files" testID="trustme-files-back" onPress={() => openPath.set(null)} />
        ) : undefined
      }
      scroll={false}
      height={600}
      maxWidth={640}
      testID="trustme-files-dialog"
    >
      <View class="min-h-0 flex-1">
        <If when={openPath()} else={<FileExplorerPane scope={scope()} active={props.open} onOpenFile={(path) => openPath.set(path)} />}>
          {(path) => <FilePane scope={scope()} target={() => ({ kind: "file" as const, path: path() })} active={props.open} />}
        </If>
      </View>
    </Dialog>
  );
}

function folderFileName(path: string): string {
  return path.split("/").filter(Boolean).pop() ?? path;
}
