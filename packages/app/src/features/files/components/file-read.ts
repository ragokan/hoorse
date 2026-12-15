// A file's text or URL, read for a panel (file/read-hooks.ts useFileText and useFileUrl in the source).
import { cleanup, signal } from "nsh";
import { errorMessage, FileDeletedError, type PanelFile } from "../logic/file-handle";

export type FileReadState<Value> = { status: "loading" } | { status: "ready"; value: Value } | { status: "error"; error: string };

/** What `read` returns, read again when the file changes on disk; a deleted file is an error. */
export function createFileRead<Value>(file: PanelFile, read: () => Promise<Value>): () => FileReadState<Value> {
  const state = signal<FileReadState<Value>>({ status: "loading" });
  let generation = 0;
  let active = true;
  const load = async () => {
    const current = ++generation;
    let next: FileReadState<Value>;
    try {
      next = { status: "ready", value: await read() };
    } catch (error) {
      next = { status: "error", error: errorMessage(error) };
    }
    if (active && current === generation) state.set(next);
  };
  void load();
  const unwatch = file.watch((event) => {
    if (event.type === "changed") {
      void load();
      return;
    }
    generation += 1;
    state.set({ status: "error", error: new FileDeletedError().message });
  });
  cleanup(() => {
    active = false;
    unwatch();
  });
  return state;
}
