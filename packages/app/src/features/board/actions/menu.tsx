// The item menu (docs/board.md § Start session): Start session in <folder>, Start session in…, Assign to me, Watch on GitHub,
// Open on GitHub. A row or card's right-click / long-press menu (`context`), or the menu of a "…" button (`press`). Start
// goes to `startSession`; the writes ask GitHub through the plugin, and a control GitHub won't let this user use stays,
// disabled, with its reason under it.
import { signal, untracked, type JSX } from "nsh";
import type { BoardItem, BoardItemDetail } from "@hoorse/protocol/board";
import { errorMessage, folderName, useCore, type HostStore } from "../../../core";
import { ContextMenu, Menu, MenuItem, MenuLabel, MenuSeparator, Submenu, toast } from "../../../ui";
import { openRepositoryUrl } from "../../work/actions";
import { boardApi, boardFailure } from "../api";
import { parentLabel, rememberStartFolder, startSession, startTarget, type StartTarget } from "./start";
import { ensureFolders } from "../folders";
import { assignBlock, assignToMe, setWatching, watchBlock } from "./writes";

type DetailState =
  | { phase: "idle" }
  | { phase: "loading" }
  | { phase: "ready"; detail: BoardItemDetail; login: string | null }
  | { phase: "unavailable"; reason: string };

/** `open`: the app opens the context menu (a table's row asks for it at its pointer) and closes it in `onClose`. */
export function ItemActionsMenu(props: { hostId: string; item: BoardItem; mode: "context" | "press"; children: JSX.Element; open?: boolean; onClose?: () => void }) {
  const core = useCore();
  const detail = signal<DetailState>({ phase: "idle" });
  // The folder a session is being created in: a toast says so, and the Start rows wait.
  const starting = signal<string | null>(null);
  const host = (): HostStore | undefined => core.host(props.hostId);
  // A row can be given another item: the target and the title follow the props, not their first values.
  const target = (): StartTarget => {
    const read = host();
    return read ? startTarget(read, props.item.repo) : { folder: null, candidates: [], loading: false };
  };
  const title = () => `#${props.item.number} ${props.item.title}`;
  const first = host();
  if (first) ensureFolders(first);

  async function readDetail(read: HostStore) {
    detail.set({ phase: "loading" });
    try {
      const answer = await boardApi(read).item({ ref: props.item.ref });
      detail.set(answer.item ? { phase: "ready", detail: answer.item, login: answer.login } : { phase: "unavailable", reason: `${props.item.ref} wasn't found` });
    } catch (error) {
      const failure = boardFailure(error);
      detail.set({ phase: "unavailable", reason: failure.message });
    }
  }

  /** Opening the menu reads what GitHub lets this user do with the item, and the folder maps its Start rows use. */
  function opened() {
    const read = host();
    if (!read) return;
    ensureFolders(read);
    for (const other of core.hosts()) if (other !== read && other.connected()) ensureFolders(other);
    void readDetail(read);
  }
  // An app that opens it hears no `onOpenChange`, and a signal is not written while the menu renders.
  if (props.open) queueMicrotask(opened);

  async function begin(hostId: string, folder: string) {
    if (untracked(starting)) return;
    starting.set(folder);
    // The menu closes on the choice, so the pending state is a toast that stays until the session opens or fails.
    const clear = toast.show(`Starting a session in ${folderName(folder)}…`, { durationMs: null });
    try {
      await startSession({ hostId, folder, item: props.item, host: core.host(hostId) });
      clear();
    } catch (error) {
      toast.error(`Couldn't start the session: ${errorMessage(error)}`);
    } finally {
      starting.set(null);
    }
  }

  function pick(hostId: string, folder: string) {
    rememberStartFolder(hostId, props.item.repo, folder);
    void begin(hostId, folder);
  }

  async function assign(read: HostStore, current: Extract<DetailState, { phase: "ready" }>) {
    const result = await assignToMe(read, current.detail);
    if (!result.ok) {
      toast.error(`Couldn't assign #${props.item.number}: ${result.reason}`);
      return;
    }
    toast.show(`Assigned #${props.item.number} to you`, { variant: "success" });
    const login = current.login;
    if (login) detail.set({ ...current, detail: { ...current.detail, assignees: [...current.detail.assignees, login] } });
  }

  async function watch(read: HostStore, current: Extract<DetailState, { phase: "ready" }>) {
    const on = current.detail.subscription !== "subscribed";
    const result = await setWatching(read, props.item.ref, on);
    if (!result.ok) {
      toast.error(`Couldn't ${on ? "watch" : "unwatch"} #${props.item.number}: ${result.reason}`);
      return;
    }
    toast.show(on ? `Watching #${props.item.number} on GitHub` : `Stopped watching #${props.item.number}`, { variant: "success" });
    detail.set({ ...current, detail: { ...current.detail, subscription: on ? "subscribed" : "unsubscribed" } });
  }

  const ready = () => {
    const state = detail();
    return state.phase === "ready" ? state : null;
  };
  const loading = () => detail().phase === "idle" || detail().phase === "loading";
  const unavailable = () => {
    const state = detail();
    return state.phase === "unavailable" ? state.reason : undefined;
  };

  const assignReason = () => {
    const state = ready();
    return state ? assignBlock(state.detail, state.login) : unavailable();
  };
  const watchReason = () => {
    const state = ready();
    return state ? watchBlock(state.detail) : unavailable();
  };
  const watching = () => ready()?.detail.subscription === "subscribed";

  /** Every connected host, with its project folders. */
  const groups = () =>
    core
      .hosts()
      .filter((other) => other.connected())
      // The root folder is the "global" project's, not a place to start in.
      .map((other) => ({ host: other, name: other.name(), folders: other.recommendedProjectPaths().filter((folder) => folder !== "/") }))
      .filter((group) => group.folders.length > 0);

  const folderRow = (hostId: string, folder: string, selected?: boolean) => (
    <MenuItem
      label={folderName(folder)}
      description={parentLabel(folder)}
      checkColumn
      selected={selected}
      disabled={starting() !== null}
      testID={`board-start-in-${hostId}-${folder}`}
      onSelect={() => pick(hostId, folder)}
    />
  );

  const items = (
    <>
      <If when={target().folder}>
        {(folder) => (
          <MenuItem
            label={`Start session in ${folderName(folder())}`}
            icon="message-square-plus"
            shortcut={["Enter"]}
            disabled={starting() !== null}
            testID="board-start-here"
            onSelect={() => void begin(props.hostId, folder())}
          />
        )}
      </If>
      <Submenu label="Start session in…" icon="folder-open" testID="board-start-in">
        <If when={target().candidates.length > 0}>
          <MenuLabel label={`In ${props.item.repo}`} />
          <Each of={target().candidates}>{(folder) => folderRow(props.hostId, folder(), folder() === target().folder)}</Each>
        </If>
        <Each of={groups()}>
          {(group) => (
            <>
              <MenuLabel label={group().name} />
              <Each of={group().folders.filter((folder) => group().host.id !== props.hostId || !target().candidates.includes(folder))}>
                {(folder) => folderRow(group().host.id, folder())}
              </Each>
            </>
          )}
        </Each>
      </Submenu>
      <MenuItem
        label="Assign to me"
        icon="plus"
        disabled={loading() || !!assignReason()}
        pending={loading()}
        description={assignReason() ?? undefined}
        testID="board-assign"
        onSelect={() => {
          const read = host();
          const state = ready();
          if (read && state) void assign(read, state);
        }}
      />
      <MenuItem
        label={watching() ? "Unwatch" : "Watch on GitHub"}
        icon={watching() ? "eye-off" : "eye"}
        disabled={loading() || !!watchReason()}
        description={watchReason() ?? undefined}
        testID="board-watch"
        onSelect={() => {
          const read = host();
          const state = ready();
          if (read && state) void watch(read, state);
        }}
      />
      <MenuSeparator />
      <MenuItem label="Open on GitHub" icon="external-link" testID="board-open-github" onSelect={() => openRepositoryUrl(props.item.url)} />
    </>
  );

  return props.mode === "context" ? (
    <ContextMenu items={items} width={280} sheetTitle={title()} testID="board-item-menu" open={props.open} onOpenChange={(open) => (open ? opened() : props.onClose?.())}>
      {props.children}
    </ContextMenu>
  ) : (
    <Menu trigger={props.children} align="end" compactMode="sheet" minWidth={280} sheetTitle={title()} testID="board-item-menu" onOpenChange={(open) => open && opened()}>
      {items}
    </Menu>
  );
}
