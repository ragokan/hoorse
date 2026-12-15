// Host › MCP servers (mcp-servers/host-screen.tsx, screens/settings/mcp-servers-page.tsx,
// mcp-servers/project-controls.tsx and scope-picker.tsx): the host's declarations with default on/off and
// remove (servers are declared in OpenCode's config), then one project's on/off, host default and reconnect. Over `hostMcp(host)`, inside a
// SettingsWriteScope (screens/settings-screen.tsx wraps the page in one).
import { cleanup, signal, View } from "nsh";
import { route } from "../../app";
import type { HostStore } from "../../core";
import {
  createMcpActions,
  hostMcp,
  retainWhileMounted,
  settingsError,
  useStoreSignal,
  type McpFolder,
  type McpFolderRow,
} from "../../core/ext";
import { SettingsInfoTip } from "../hosts/pages";
import { Alert, BUTTON_HEIGHT, Button, confirmDialog, DropdownTrigger, Menu, MenuItem, Select, SettingsCard, SettingsRow, SettingsSection, Switch, UiText, verticalHitSlop } from "../../ui";
import { SettingsWriteScope, useHost, useSettingsWritesAllowed } from "./shared";

const DECLARATIONS_INFO = "Turn each server on or off per project below. A project with no setting follows the server's default.";
const PROJECT_INFO = "Turning a server on or off reloads every agent in this project. A running turn stops and continues.";

/** The folder the route opens this host's MCP page on, or null. */
function routeDirectory(hostId: string): string | null {
  const r = route();
  return r.kind === "settings" && r.page === "mcp" && r.hostId === hostId ? (r.directory ?? null) : null;
}

/** useMcpActions: an action tracker closed with the component. */
function useMcpActions() {
  const actions = createMcpActions();
  cleanup(() => actions.close());
  const state = useStoreSignal(actions);
  return { actions, state };
}

export function McpPage(props: { hostId?: string }) {
  const host = useHost(props.hostId);
  return (
    <If when={host()}>
      {(current) => (
        <SettingsWriteScope host={current()}>
          <McpContent host={current()} />
        </SettingsWriteScope>
      )}
    </If>
  );
}

function McpContent(props: { host: HostStore }) {
  const mcp = retainWhileMounted(hostMcp(props.host));
  const allowed = useSettingsWritesAllowed();
  const writable = () => mcp.writable(allowed());
  const state = () => mcp.state();
  const loaded = () => !!state().data;
  return (
    <View testID="host-settings-mcp">
      <SettingsSection title="Host declarations" info={<SettingsInfoTip title="Host declarations" info={DECLARATIONS_INFO} />}>
        <If when={state().phase === "error"}>
          <Alert variant="error" description={settingsError((state() as { error: unknown }).error)} testID="mcp-catalog-error">
            <Button onPress={() => void mcp.refresh()}>
              Retry
            </Button>
          </Alert>
        </If>
        <If when={!loaded() && (state().phase === "disconnected" || state().phase === "loading")}>
          <Alert description="Connecting…" />
        </If>
        <If when={loaded()}>
          <If
            when={mcp.rows().length > 0}
            else={<Alert description="No MCP servers declared. Declare them in OpenCode's config to make them available to agents." testID="mcp-catalog-empty" />}
          >
            <SettingsCard testID="mcp-catalog">
              <Each of={mcp.rows()} key={(row) => row.name}>
                {(row, index) => (
                  <CatalogRow
                    host={props.host}
                    name={row().name}
                    first={index() === 0}
                    writable={writable()}
                  />
                )}
              </Each>
            </SettingsCard>
          </If>
        </If>
      </SettingsSection>
      <ProjectSettings host={props.host} />
    </View>
  );
}

function CatalogRow(props: { host: HostStore; name: string; first: boolean; writable: boolean }) {
  const mcp = hostMcp(props.host);
  const { actions, state } = useMcpActions();
  const row = () => mcp.rows().find((entry) => entry.name === props.name)!;
  const action = () => state().save;
  const pending = () => action()?.status === "pending";
  const validCommand = () => row().remote || row().hint !== "Invalid command; fix it in OpenCode's config";
  const toggle = (enabled: boolean) => {
    if (!row().toggleEdit(enabled)) return;
    void actions.run("save", () => mcp.setDefaultEnabled(props.name, enabled));
  };
  const remove = async () => {
    const confirmed = await confirmDialog({
      title: `Remove ${row().displayName}?`,
      message: "Agents already running keep it until their session next reloads. Projects stop offering it.",
      confirmLabel: "Remove",
      cancelLabel: "Cancel",
      destructive: true,
    });
    if (confirmed) await actions.run("save", () => mcp.remove(props.name));
  };
  const actionsDisabled = () => pending() || !props.writable || !row().editable;
  return (
    <View class={props.first ? undefined : "border-t border-border"} testID={`mcp-catalog-row-${props.name}`}>
      <SettingsRow label={row().displayName} hint={row().hint}>
        <View class="flex-row items-center gap-3">
          <Switch
            checked={row().enabled}
            disabled={pending() || !props.writable || !row().editable || !validCommand()}
            onChange={toggle}
            accessibilityLabel={`${row().displayName}: Default on`}
            testID={`mcp-catalog-default-${props.name}`}
          />
          <If
            when={!actionsDisabled()}
            else={
              <View accessibilityLabel={`${row().displayName}: Actions`}>
                <DropdownTrigger label="Actions" disabled />
              </View>
            }
          >
            <Menu compactMode="sheet"
              align="end"
              trigger={
                <View accessibilityLabel={`${row().displayName}: Actions`} testID={`mcp-catalog-actions-${props.name}`}>
                  <DropdownTrigger label="Actions" />
                </View>
              }
            >
              <MenuItem label="Remove" onSelect={() => void remove()} testID={`mcp-catalog-remove-${props.name}`} />
            </Menu>
          </If>
        </View>
      </SettingsRow>
      <If when={pending()}>
        <Alert description="Saving…" />
      </If>
      <If when={action()?.status === "saved"}>
        <Alert description="Saved" />
      </If>
      <If when={action()?.status === "failed"}>
        <Alert variant="error" description={(action() as { error: Error }).error.message}>
          <Button size="sm" onPress={() => void actions.retry("save")}>
            Retry
          </Button>
        </Alert>
      </If>
    </View>
  );
}

// ---- project settings ------------------------------------------------------------------------

function ProjectSettings(props: { host: HostStore }) {
  const mcp = hostMcp(props.host);
  const choice = signal<string | null>(null);
  const options = () => mcp.projectOptions();
  const controlFolder = () => mcp.catalog.controlFolder();
  const selected = () => choice() ?? routeDirectory(props.host.id) ?? options()[0]?.id ?? null;
  return (
    <SettingsSection title="Project settings" info={<SettingsInfoTip title="Project settings" info={PROJECT_INFO} />}>
      <If when={options().length > 0}>
        <SettingsCard>
          <SettingsRow label="Project">
            <Select
              options={options().map((option) => ({ value: option.id, label: option.label, description: option.description }))}
              value={selected()}
              onChange={(id) => choice.set(id)}
              placeholder="Select a project"
              accessibilityLabel="Select a project"
              title="Select a project"
              searchable
              searchPlaceholder="Select a project"
              size="sm"
              hitSlop={verticalHitSlop(BUTTON_HEIGHT.sm)}
              testID="mcp-project-picker"
            />
          </SettingsRow>
        </SettingsCard>
      </If>
      <If when={options().length === 0 && controlFolder() !== null && props.host.controlFolder() !== null}>
        <Alert description="No projects on this host" testID="mcp-no-projects" />
      </If>
      <If when={selected() && selected() !== controlFolder() ? selected() : null}>
        {(directory) => (
          <Each of={[directory()]}>
            {(dir) => <FolderControls host={props.host} directory={dir()} />}
          </Each>
        )}
      </If>
    </SettingsSection>
  );
}

function FolderControls(props: { host: HostStore; directory: string }) {
  const folder = retainWhileMounted(hostMcp(props.host).folder(props.directory));
  const allowed = useSettingsWritesAllowed();
  const ready = () => !!folder.definitions.data() && !!folder.current();
  return (
    <View testID="mcp-folder">
      <If when={folder.error()}>
        <Alert variant="error" description={settingsError(folder.error())}>
          <Button onPress={() => void folder.refresh()}>
            Retry
          </Button>
        </Alert>
      </If>
      <If when={!ready() && !folder.error()}>
        <Alert description="Connecting…" />
      </If>
      <If when={ready()}>
        <SettingsCard>
          <Each of={folder.rows()} key={(row) => row.name}>
            {(row, index) => <FolderRow folder={folder} name={row().name} first={index() === 0} writable={folder.writable(allowed())} />}
          </Each>
        </SettingsCard>
      </If>
    </View>
  );
}

function FolderRow(props: { folder: McpFolder; name: string; first: boolean; writable: boolean }) {
  const { actions, state } = useMcpActions();
  const row = (): McpFolderRow => props.folder.rows().find((entry) => entry.name === props.name)!;
  let observedStatus = row().connection?.status;
  // A server that comes up clears the last reconnect failure.
  const status = () => {
    const next = row().connection?.status;
    if (observedStatus !== "connected" && next === "connected") actions.reset("reconnect");
    observedStatus = next;
    return next;
  };
  const saving = () => state().save?.status === "pending";
  const reconnecting = () => state().reconnect?.status === "pending";
  const pending = () => saving() || reconnecting();
  const disabled = () => !props.writable || pending();
  const hint = () => {
    status();
    if (saving()) return "Saving…";
    if (reconnecting()) return "Reconnecting…";
    return row().hint;
  };
  const change = async (enabled: boolean, retry?: boolean) => {
    await props.folder.setEnabled(props.name, enabled, retry);
    actions.reset("reconnect");
  };
  const inherit = async (retry?: boolean) => {
    await props.folder.inherit(props.name, retry);
    actions.reset("reconnect");
  };
  const reconnect = () => void actions.run("reconnect", () => props.folder.reconnect(props.name));
  const reconnectFailure = () => {
    const current = state().reconnect;
    return row().enabled && current?.status === "failed" ? current.error.message : undefined;
  };
  const menuTrigger = (
    <View accessibilityLabel={`${row().displayName}: Project actions`} testID={`mcp-project-actions-${props.name}`}>
      <DropdownTrigger label="Actions" disabled={pending()} />
    </View>
  );
  return (
    <View class={props.first ? undefined : "border-t border-border"} testID={`mcp-project-row-${props.name}`}>
      <SettingsRow label={row().displayName} hint={hint()}>
        <View class="flex-row items-center gap-3">
          <Switch
            checked={row().enabled}
            disabled={disabled() || !row().canSet}
            onChange={(enabled) => void actions.run("save", () => change(enabled), () => change(enabled, true))}
            accessibilityLabel={`${row().displayName}: Project`}
            testID={`mcp-project-${props.name}`}
          />
          <If when={!pending()} else={menuTrigger}>
            <Menu compactMode="sheet" align="end" trigger={menuTrigger}>
              <MenuItem label="Reconnect" disabled={!row().canReconnect || disabled()} onSelect={reconnect} testID={`mcp-project-reconnect-${props.name}`} />
              <MenuItem
                label="Use host default"
                disabled={!row().canReset || disabled()}
                onSelect={() => void actions.run("save", () => inherit(), () => inherit(true))}
                testID={`mcp-project-inherit-${props.name}`}
              />
            </Menu>
          </If>
        </View>
      </SettingsRow>
      <ConnectionNotice
        name={row().displayName}
        status={row().status}
        reconnectFailure={reconnectFailure()}
        canReconnect={row().canReconnect}
        disabled={disabled()}
        onReconnect={reconnect}
      />
      <If when={state().save?.status === "failed"}>
        <Alert variant="error" description={(state().save as { error: Error }).error.message}>
          <Button onPress={() => void actions.retry("save")}>
            Retry
          </Button>
        </Alert>
      </If>
    </View>
  );
}

function ConnectionNotice(props: {
  name: string;
  status: McpFolderRow["status"];
  reconnectFailure?: string;
  canReconnect: boolean;
  disabled: boolean;
  onReconnect: () => void;
}) {
  const kind = () => (props.status.endpoint && props.status.detail ? "not_running" : props.status.detail ? "error" : "plain");
  return (
    <If
      when={kind() === "not_running"}
      else={
        <If when={kind() === "error" || props.reconnectFailure}>
          <Alert variant="error" description={kind() === "error" ? props.status.detail : props.reconnectFailure}>
            <View class="min-w-0 flex-1 gap-2">
              <If when={props.canReconnect}>
                <View class="flex-row gap-2">
                  <Button
                    disabled={props.disabled}
                    accessibilityLabel={props.reconnectFailure ? "Retry reconnect" : `${props.name}: Reconnect`}
                    onPress={props.onReconnect}
                  >
                    {props.reconnectFailure ? "Retry reconnect" : "Reconnect"}
                  </Button>
                </View>
              </If>
              <If when={kind() === "error" && props.reconnectFailure}>
                <UiText size="base" color="foreground-muted">
                  {props.reconnectFailure ?? ""}
                </UiText>
              </If>
            </View>
          </Alert>
        </If>
      }
    >
      <NotRunningNotice
        name={props.name}
        endpoint={props.status.endpoint ?? ""}
        detail={props.status.detail ?? ""}
        failure={props.reconnectFailure}
        canReconnect={props.canReconnect}
        disabled={props.disabled}
        onReconnect={props.onReconnect}
      />
    </If>
  );
}

function NotRunningNotice(props: {
  name: string;
  endpoint: string;
  detail: string;
  failure?: string;
  canReconnect: boolean;
  disabled: boolean;
  onReconnect: () => void;
}) {
  const showDetail = signal(false);
  // The messages sit below the buttons so a toggled detail or a failure never moves a button.
  return (
    <Alert variant="warning" title={`Not running: nothing is listening at ${props.endpoint}`}>
      <View class="min-w-0 flex-1 gap-2">
        <View class="flex-row gap-2">
          <If when={props.canReconnect}>
            <Button disabled={props.disabled} accessibilityLabel={`${props.name}: Reconnect`} onPress={props.onReconnect}>
              Reconnect
            </Button>
          </If>
          <Button
            variant="ghost"
            accessibilityLabel={`${props.name}: ${showDetail() ? "Hide details" : "Show details"}`}
            onPress={() => showDetail.set(!showDetail())}
          >
            {showDetail() ? "Hide details" : "Show details"}
          </Button>
        </View>
        <If when={props.failure}>
          <UiText size="base" color="foreground-muted">
            {props.failure ?? ""}
          </UiText>
        </If>
        <If when={showDetail()}>
          <UiText size="base" color="foreground-muted" selectable>
            {props.detail}
          </UiText>
        </If>
      </View>
    </Alert>
  );
}