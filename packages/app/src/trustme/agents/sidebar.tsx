// Trustme's sidebar: Dashboard, the agents the daemon says this person can see (icon, name, status), and Settings.
// Opening an agent asks the daemon for its main conversation (`trustme.agent.main`) and navigates to that session.
import { cleanup, signal, View } from "nsh";
import {
  isCompact,
  navigate,
  route,
  showMobileAgent,
  sidebarOwnsTopLeft,
  SidebarCloseButton,
  toggleSettings,
} from "../../app";
import { useCore, type HostStore } from "../../core";
import {
  Button,
  densityIconSize,
  Icon,
  IconButton,
  PRESSABLE_FOCUS_RING,
  Pressable,
  ScrollArea,
  sizingClass,
  sizingRadius,
  Spinner,
  STATUS_PRESENTATION,
  StatusIndicator,
  touchFloorSlop,
  UiText,
  cx,
} from "../../ui";
import { trustmeHost } from "../people/host";
import { AgentIcon } from "./icon";
import { openAgentSession } from "./open";
import { openShare } from "./share";
import { agentBucket } from "./status";
import { trustmeAgents, type TrustmeAgentsStore } from "./store";
import { agentKey, type AgentView } from "./types";

const ROW_INSET_CLASS = sizingClass("px", { touch: 10, pointer: 8 });
const ROW_CLASS = cx(
  "flex-row items-center active:bg-surface2",
  sizingClass("min-h", { touch: 44, pointer: 30 }),
  "max-md:min-h-[40px]",
  sizingRadius({ touch: "container", pointer: "control" }),
  PRESSABLE_FOCUS_RING.inside,
);
const ROW_CONTENT_CLASS = cx(
  "min-w-0 flex-1 flex-row items-center",
  sizingClass("gap", { touch: 14, pointer: 10 }),
  sizingClass("px", { touch: 12, pointer: 10 }),
);

export function TrustmeSidebar() {
  const core = useCore();
  const host = () => trustmeHost(core);
  return (
    <View class="min-h-0 flex-1" testID="trustme-sidebar">
      <TrustmeTopNav />
      <View class="min-h-0 flex-1" testID="trustme-agent-list">
        <If when={host()} else={<UiText size="sm" color="foreground-muted" class="px-4 py-3" testID="trustme-sidebar-no-host">No host connected yet.</UiText>}>
          {(value) => <TrustmeAgentList host={value()} />}
        </If>
      </View>
      <TrustmeFooter />
    </View>
  );
}

function TrustmeTopNav() {
  return (
    <View
      class={cx(
        "gap-0 border-b border-border pb-1 md:gap-px md:pb-2.5",
        sidebarOwnsTopLeft() ? "pt-1" : sizingClass("pt", { touch: 2, pointer: 8 }),
      )}
      testID="trustme-sidebar-nav"
    >
      <View class="flex-row items-center">
        <View class="min-w-0 flex-1">
          <TrustmeNavRow
            label="Dashboard"
            icon="house"
            active={() => route().kind === "dashboard"}
            testID="trustme-sidebar-dashboard"
            onPress={() => {
              if (isCompact()) showMobileAgent();
              navigate({ kind: "dashboard" });
            }}
          />
        </View>
        <If when={isCompact()}>
          <View class="-my-0.5 shrink-0">
            <SidebarCloseButton onPress={showMobileAgent} />
          </View>
        </If>
      </View>
    </View>
  );
}

function TrustmeFooter() {
  return (
    <View class={cx("border-t border-border", sizingClass("py", { touch: 6, pointer: 6 }))} testID="trustme-sidebar-footer">
      <TrustmeNavRow
        label="Settings"
        icon="settings"
        active={() => route().kind === "settings"}
        testID="trustme-sidebar-settings"
        onPress={() => {
          if (isCompact()) showMobileAgent();
          toggleSettings();
        }}
      />
    </View>
  );
}

function TrustmeNavRow(props: {
  label: string;
  icon: "house" | "settings";
  active: () => boolean;
  testID: string;
  onPress: () => void;
}) {
  const hovered = signal(false);
  const strong = () => hovered() || props.active();
  const slop = touchFloorSlop(40);
  return (
    <View class={ROW_INSET_CLASS}>
      <View
        role="button"
        focusable
        accessibilityLabel={props.label}
        accessibilityState={{ selected: props.active() }}
        testID={props.testID}
        class={cx(ROW_CLASS, (hovered() || props.active()) && "bg-surface-sidebar-hover")}
        hitSlop={slop === undefined ? undefined : { top: slop, bottom: slop }}
        onMouseEnter={() => hovered.set(true)}
        onMouseLeave={() => hovered.set(false)}
        onPress={() => props.onPress()}
      >
        <View class={ROW_CONTENT_CLASS}>
          <Icon name={props.icon} size={densityIconSize("md")} color={strong() ? "foreground" : "foreground-muted"} />
          <UiText size="base" weight="book" color={strong() ? "foreground" : "foreground-secondary"} numberOfLines={1} class="min-w-0 shrink">
            {props.label}
          </UiText>
        </View>
      </View>
    </View>
  );
}

function TrustmeAgentList(props: { host: HostStore }) {
  const store = trustmeAgents(props.host);
  cleanup(store.retain());
  const errorText = signal<string | null>(null);
  const opening = signal<string | null>(null);
  const data = () => store.data();
  const state = () => store.state();
  const agents = () => data() ?? [];
  const open = (agent: AgentView) => {
    if (opening()) return;
    errorText.set(null);
    opening.set(agent.directory);
    void openAgentSession(props.host, agent)
      .then(() => {
        if (isCompact()) showMobileAgent();
      })
      .catch((error: unknown) => {
        errorText.set(error instanceof Error && error.message ? error.message : "Could not open this agent.");
      })
      .finally(() => opening.set(null));
  };
  return (
    <View class="min-h-0 flex-1">
      <View class="flex-row items-center justify-between px-4 pb-1 pt-3">
        <UiText size="xs" weight="medium" color="foreground-muted" tracking="wide">
          AGENTS
        </UiText>
        <If when={state().phase === "loading"}>
          <Spinner size={14} accessibilityLabel="Loading agents" />
        </If>
      </View>
      <If when={errorText()}>
        {(message) => (
          <UiText size="xs" color="destructive-text" class="px-4 pb-1" testID="trustme-sidebar-error">
            {message()}
          </UiText>
        )}
      </If>
      <If
        when={data() !== undefined}
        else={
          <If when={state().phase === "error"}>
            <View class="items-center gap-2 px-4 py-3" testID="trustme-agents-error">
              <UiText size="sm" color="foreground-muted" class="text-center">
                Could not load agents.
              </UiText>
              <Button size="sm" variant="ghost" hitSlop={touchFloorSlop(32)} testID="trustme-agents-retry" onPress={() => void store.refresh()}>
                Retry
              </Button>
            </View>
          </If>
        }
      >
        <ScrollArea class="min-h-0 flex-1" scrollbar={false} contentClass="gap-0.5 pb-2">
          <If
            when={agents().length > 0}
            else={
              <UiText size="sm" color="foreground-muted" class="px-4 py-2" testID="trustme-agents-empty">
                No agents yet.
              </UiText>
            }
          >
            <Each of={agents()} key={(agent) => agent.directory}>
              {(agent) => (
                <TrustmeAgentRow
                  host={props.host}
                  store={store}
                  agent={agent()}
                  opening={opening() === agent().directory}
                  onOpen={() => open(agent())}
                />
              )}
            </Each>
          </If>
        </ScrollArea>
      </If>
    </View>
  );
}

function TrustmeAgentRow(props: {
  host: HostStore;
  store: TrustmeAgentsStore;
  agent: AgentView;
  opening: boolean;
  onOpen: () => void;
}) {
  const hovered = signal(false);
  const key = () => agentKey(props.agent);
  const bucket = () => agentBucket(props.host, props.agent);
  const selected = () => {
    const r = route();
    return r.kind === "session" && r.hostId === props.host.id && !!props.agent.mainSessionId && r.sessionId === props.agent.mainSessionId;
  };
  const slop = touchFloorSlop(40);
  return (
    <View class={cx("flex-row items-center", ROW_INSET_CLASS)} testID={"trustme-agent-item-" + key()}>
      <Pressable
        role="button"
        accessibilityLabel={props.agent.name + ", " + STATUS_PRESENTATION[bucket()].label}
        accessibilityState={{ selected: selected() }}
        testID={"trustme-agent-row-" + key()}
        class={cx(ROW_CLASS, "min-w-0 flex-1", (hovered() || selected()) && "bg-surface-sidebar-hover")}
        onMouseEnter={() => hovered.set(true)}
        onMouseLeave={() => hovered.set(false)}
        onPress={() => props.onOpen()}
      >
        <View class={ROW_CONTENT_CLASS}>
          <AgentIcon agent={props.agent} size={isCompact() ? 26 : 22} />
          <UiText
            size="base"
            weight="book"
            color={hovered() || selected() ? "foreground" : "foreground-secondary"}
            numberOfLines={1}
            class="min-w-0 shrink flex-1"
          >
            {props.agent.name}
          </UiText>
          <View
            class="shrink-0 items-center justify-center"
            accessibilityLabel={"Status: " + STATUS_PRESENTATION[bucket()].label}
            testID={"trustme-agent-status-" + key()}
          >
            <StatusIndicator bucket={bucket()} backdrop="surface-sidebar" />
          </View>
        </View>
      </Pressable>
      <IconButton
        icon="eye"
        size="small"
        accessibilityLabel={"Sharing for " + props.agent.name}
        tooltip="Sharing"
        testID={"trustme-agent-share-" + key()}
        onPress={() => openShare(props.host, props.agent)}
      />
    </View>
  );
}
