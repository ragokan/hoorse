// Open in Zed and reveal in Finder: src/app's desktop targets (desktop/editors.ts, the source's
// desktop/src/features/editor-targets after ED1: Zed and a reveal-only Finder).
// `revealInFinder` and `openInEditor` go through `openDesktopTarget`, so the launches live there. Open in
// default app has no export there (its `openPathInDefaultApp` needs a host and refuses files outside its
// allow-list), so `openWithDefaultApp` stays here: `open <path>` over the process capability (open).
import { FINDER_TARGET, openDesktopTarget } from "../../app";
import { run } from "process";

export type Runner = (command: string, args: string[]) => Promise<{ code?: number | null; stderr: string }>;

let runner: Runner = (command, args) => run(command, args, { timeoutMs: 15_000 });

/** Replaces the `open` runner of Open in default app (tests); returns a function that restores it. */
export function configureOpenRunner(next: Runner): () => void {
  const previous = runner;
  runner = next;
  return () => {
    runner = previous;
  };
}

/** Shows `path` selected in a Finder window (shell.showItemInFolder): the Finder target, `open -R`. */
export function revealInFinder(path: string): Promise<void> {
  return openDesktopTarget({ editorId: FINDER_TARGET.id, workspacePath: path });
}

/** Opens the folder `path` in Zed. */
export function openInEditor(path: string): Promise<void> {
  return openDesktopTarget({ editorId: "zed", workspacePath: path });
}

/** Opens `path` with its default app (shell.openPath). */
export function openWithDefaultApp(path: string): Promise<void> {
  return openCommand([path]);
}

async function openCommand(args: string[]): Promise<void> {
  const out = await runner("open", args);
  if (out.code !== 0) throw new Error(out.stderr.trim() || `open exited with ${out.code}`);
}
