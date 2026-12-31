// The project's MCP servers pill: "mcp · 1/2", a muted plug glyph (`pillGlyphSize()`) and spinner while connecting, the pill body
// surface2 hovered, pressed or open; it reads the state again on open. It is shown while loading, failed, or with servers.
// The menu: 400 wide, above, start-aligned; a row per server with its 8 pt status dot or a spinner, the status line,
// the check, Reconnect; an error alert with Retry; "Project MCP settings", which opens Settings → MCP
// on this project.
// Data: core's McpFolder (hostMcp(host).folder(directory)), retained while the app is seen.
import { cleanup, signal, View, windowSize } from "nsh";
import { navigate, retainWhileAppDataActive } from "../../../app";
import type { HostStore } from "../../../core";
import { createMcpActions, hostMcp, type McpActionState, type McpFolder, type McpFolderRow, settingsError } from "../../../core/ext";
import { Alert, BUTTON_HEIGHT, Button, cx, Icon, Menu, MenuItem, MenuSeparator, sizingClass, Spinner, UiText, verticalHitSlop } from "../../../ui";
import { chipLabelSize, PILL_CLASS, PILL_HIT_SLOP, pillGlyphSize } from "./bar";

type McpPhase = "disconnected" | "loading" | "ready" | "error";

/** The folder's read state as one ReadState (createComposerMcpModel's source). */
export function mcpState(folder: McpFolder): { phase: McpPhase; rows: McpFolderRow[] | undefined; error?: unknown } {
  const policy = folder.policy.state();
  const definitions = folder.definitions.state();
  const rows = policy.data && definitions.data ? folder.rows() : undefined;
  const error = folder.error();
  if (error !== undefined) return { phase: "error", rows, error };
  if (policy.phase === "disconnected" || definitions.phase === "disconnected") return { phase: "disconnected", rows };
  if (policy.phase === "ready" && definitions.phase === "ready") return { phase: "ready", rows: rows ?? [] };
  return { phase: "loading", rows };
}

/** The project's McpFolder (one per host and directory). */
export function composerMcpFolder(host: HostStore, directory: string): McpFolder {
  return hostMcp(host).folder(directory);
}

/**
 * Keeps `folder` read while the calling owner lives and the app is seen (useComposerMcp's `enabled`
 * with useAppDataActive); a hidden app lets go and reads again on return. Call it in an effect or a
 * component body.
 */
export function retainComposerMcp(folder: McpFolder, when?: () => boolean): void {
  retainWhileAppDataActive(folder, when ? { when } : undefined);
}

/** MENU_VIEWPORT_GUTTER: a `scrollable` menu stops 8 pt from the window's edges. */
const MENU_VIEWPORT_GUTTER = 8;

/** Shown while the state loads or fails, or when the project has servers. */
export function mcpVisible(folder: McpFolder): boolean {
  const state = mcpState(folder);
  return state.phase !== "ready" || (state.rows?.length ?? 0) > 0;
}

/**
 * The chip's label for a read state. A read that is pending, or whose host is not connected yet, is
 * "Connecting..." (the spinner); only a failure reads "Couldn't load".
 */
export function mcpLabel(current: ReturnType<typeof mcpState>) {
  let status = "Connecting...";
  let spoken: string | null = null;
  let pending = true;
  if (current.phase === "error") {
    status = "Couldn't load";
    pending = false;
  }
  if (current.rows) {
    const count = current.rows.filter((entry) => entry.enabled).length;
    pending = false;
    status = `${count}/${current.rows.length}`;
    spoken = `${count} of ${current.rows.length} on`;
  }
  return { visible: `mcp · ${status}`, spoken: `MCP servers, ${spoken ?? status}`, pending };
}

/** The MCP pill over the composer, or the same control with no box on New session's composer header (`inHeader`). */
export function ComposerMcpControl(props: { hostId: string; folder: McpFolder; readOnly?: boolean; inHeader?: boolean }) {
  const open = signal(false);
  const state = () => mcpState(props.folder);
  const label = () => mcpLabel(state());
  const refresh = () => {
    void props.folder.refresh().catch(() => {});
  };
  return (
    <If when={mcpVisible(props.folder)}>
      <Menu
        open={open()}
        onOpenChange={(next) => {
          open.set(next);
          if (next) refresh();
        }}
        placement="top"
        align={props.inHeader ? "end" : "start"}
        width={400}
        // McpAgentMenu is `scrollable` with no maxHeight of its own: the window less the gutters.
        maxHeight={Math.max(windowSize().height - MENU_VIEWPORT_GUTTER * 2, 0)}
        testID="composer-mcp-menu"
        compactMode="sheet"
        trigger={
          <View
            role="button"
            class={cx(
              props.inHeader ? cx("flex-row items-center rounded-(--radius-control) px-2", sizingClass("h", { touch: 44, pointer: 28 })) : PILL_CLASS,
              "gap-1.5 hover:bg-surface2 active:bg-surface2",
              open() && "bg-surface2",
            )}
            accessibilityLabel={label().spoken}
            accessibilityState={{ busy: label().pending }}
            hitSlop={props.inHeader ? undefined : { top: PILL_HIT_SLOP(), bottom: PILL_HIT_SLOP() }}
            testID="composer-mcp-pill"
          >
            <Icon name="plug" size={pillGlyphSize()} color="foreground-muted" />
            <If when={label().pending}>
              <Spinner size={pillGlyphSize()} color="foreground-muted" />
            </If>
            <UiText size={chipLabelSize()} color="foreground-secondary" numberOfLines={1}>
              {label().visible}
            </UiText>
          </View>
        }
      >
        <McpAgentControls folder={props.folder} readOnly={props.readOnly} onRetry={refresh} />
        <MenuSeparator />
        <MenuItem
          label="Project MCP settings"
          leading={<Icon name="settings" size={16} color="foreground-muted" />}
          testID="composer-mcp-manage"
          onSelect={() => navigate({ kind: "settings", page: "mcp", hostId: props.hostId, directory: props.folder.directory })}
        />
      </Menu>
    </If>
  );
}

function McpAgentControls(props: { folder: McpFolder; readOnly?: boolean; onRetry: () => void }) {
  const state = () => mcpState(props.folder);
  const names = () => (state().rows ?? []).map((row) => row.name);
  return (
    <If
      when={state().phase !== "error" && state().phase !== "disconnected"}
      else={
        <Alert variant="error" description={state().phase === "error" ? settingsError(state().error) : "Host is disconnected."}>
          <Button variant="outline" size="sm" onPress={props.onRetry}>
            Retry
          </Button>
        </Alert>
      }
    >
      <If when={state().rows} else={<MenuItem label="Connecting..." disabled />}>
        <Each of={names()}>
          {(name) => (
            <McpAgentRow
              folder={props.folder}
              row={() => state().rows?.find((row) => row.name === name())}
              writable={() => state().phase === "ready" && !props.readOnly}
            />
          )}
        </Each>
      </If>
    </If>
  );
}

type Tone = "connected" | "unreachable" | "error" | "idle";
const TONE_COLOR = {
  connected: "status-dot-success",
  unreachable: "status-dot-warning",
  error: "status-dot-danger",
  idle: "foreground-muted",
} as const;

function connectionTone(row: McpFolderRow): Tone {
  if (!row.enabled) return "idle";
  if (row.connection?.status === "connected") return "connected";
  if (row.connection?.status === "failed" || row.connection?.status === "needs_auth") return "error";
  return "unreachable";
}

function connectionLabel(row: McpFolderRow): string {
  if (row.reason === "control_folder_refused") return "MCP is disabled in the control folder.";
  return row.status.detail ? `${row.status.label}: ${row.status.detail}` : row.status.label;
}

function McpAgentRow(props: { folder: McpFolder; row: () => McpFolderRow | undefined; writable: () => boolean }) {
  const actions = createMcpActions();
  const actionState = signal<Readonly<Record<string, McpActionState>>>(actions.getState());
  const unsubscribe = actions.subscribe(() => actionState.set(actions.getState()));
  cleanup(() => {
    unsubscribe();
    actions.close();
  });
  // The value the request in flight moves the row to, shown from the press on.
  const requested = signal<boolean | null>(null);
  const toggling = () => actionState().save?.status === "pending";
  const reconnecting = () => actionState().reconnect?.status === "pending";
  const failure = (key: string) => {
    const entry = actionState()[key];
    return entry?.status === "failed" ? entry.error.message : null;
  };
  const toggle = () => {
    const row = props.row();
    if (!row) return;
    const enabled = !row.enabled;
    requested.set(enabled);
    void actions.run(
      "save",
      () => props.folder.setEnabled(row.name, enabled),
      () => props.folder.setEnabled(row.name, enabled, true),
    );
  };
  const reconnect = () => {
    const row = props.row();
    if (row) void actions.run("reconnect", () => props.folder.reconnect(row.name));
  };
  return (
    <If when={props.row()}>
      {(row) => {
        const pending = () => toggling() || reconnecting();
        const status = () => (toggling() ? (requested() ? "Turning on…" : "Turning off…") : reconnecting() ? "Reconnecting…" : connectionLabel(row()));
        const retryable = () => row().canReconnect && !pending() && props.writable();
        return (
          <>
            <MenuItem
              label={row().displayName}
              selected={row().enabled}
              pending={pending()}
              leading={<View class={`size-2 rounded-(--radius-round) bg-${TONE_COLOR[connectionTone(row())]}`} testID={`mcp-status-${row().name}`} />}
              description={status()}
              disabled={pending() || !row().canSet || !props.writable()}
              trailing={
                retryable() ? (
                  <Button variant="outline" size="xs" hitSlop={verticalHitSlop(BUTTON_HEIGHT.xs)} onPress={reconnect} accessibilityLabel={`Reconnect: ${row().displayName}`} testID={`mcp-reconnect-${row().name}`}>
                    Reconnect
                  </Button>
                ) : undefined
              }
              keepOpen
              onSelect={toggle}
              testID={`mcp-toggle-${row().name}`}
            />
            <If when={failure("save")}>
              {(error) => (
                <Alert variant="error" description={error()}>
                  <Button variant="outline" size="sm" onPress={() => void actions.retry("save")}>
                    Retry
                  </Button>
                </Alert>
              )}
            </If>
            <If when={failure("reconnect")}>
              {(error) => (
                <Alert variant="error" description={error()}>
                  <Button variant="outline" size="sm" onPress={reconnect}>
                    Retry
                  </Button>
                </Alert>
              )}
            </If>
          </>
        );
      }}
    </If>
  );
}
