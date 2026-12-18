// The add host flow: "Direct connection" (host, port, SSL, password, Advanced URI) straight away, which
// probes the address and saves it (probe.ts, over core's HostRegistry.probeAndUpsert). Remote SSH and the
// method sheet are gone.
import { batch, cleanup, platform, signal, untracked, View } from "nsh";
import { Checkbox, Collapsible } from "nsh/base";
import { CoreContext, type Core } from "../../core";
import { APP_NAME } from "../../app/constants";
import { cx, FormDialog, Icon, TextField, UiText, weightClass } from "../../ui";
import {
  currentHostProber,
  DEFAULT_DAEMON_PORT,
  describeConnectionFailure,
  directConnectionIssues,
  draftFromConnectionUri,
  buildDirectConnectionUri,
  prepareDirectConnection,
  probeAndUpsertDirectConnection,
  visibleDirectConnectionIssues,
  type DirectConnectionField,
  type PreparedDirectConnection,
} from "./probe";

// iOS draws a Done bar over a number pad that has a return key type. The iPad's number keyboard has its own return
// key, and the bar takes room the landscape dialog needs above the keyboard.
const PORT_RETURN_KEY_TYPE = platform.os === "ios" && platform.idiom === "pad" ? undefined : "done";

type Stage = "closed" | "direct";

const stage = signal<Stage>("closed");
let onAdded: ((hostId: string, info: { isNewHost: boolean }) => void) | null = null;
/** Bumped on each open of the direct form: a fresh form every time (AddHostModal's generation key). */
const generation = signal(0);

export interface OpenAddHostOptions {
  onAdded?: (hostId: string, info: { isNewHost: boolean }) => void;
}

/** Starts the add host flow (useAddHost): the Direct connection form. `AddHostDialogs` must be mounted. */
export function openAddHost(options: OpenAddHostOptions = {}): void {
  onAdded = options.onAdded ?? null;
  openDirect();
}

function openDirect() {
  batch(() => {
    generation.set(generation() + 1);
    stage.set("direct");
  });
}

export function closeAddHost(): void {
  stage.set("closed");
}


function FieldLabel(props: { children: string }) {
  return (
    <UiText size="base" color="foreground-muted" class={weightClass("medium")}>
      {props.children}
    </UiText>
  );
}

/** One form per open. */
function DirectConnectionForm(props: { core: Core | null }) {
  const saving = signal(false);
  const touched = signal<Partial<Record<DirectConnectionField, boolean>>>({});
  const attempted = signal(false);
  const failure = signal("");
  const host = signal("");
  const port = signal(String(DEFAULT_DAEMON_PORT));
  const useTls = signal(false);
  const password = signal("");
  const passwordVisible = signal(false);
  const advancedOpen = signal(false);
  const advancedUri = signal("");

  const draft = () => ({ host: host(), port: port(), useTls: useTls(), password: password() });
  const issues = () => directConnectionIssues({ advanced: advancedOpen(), draft: draft(), uri: advancedUri() });
  const shown = () => visibleDirectConnectionIssues({ issues: issues(), touched: touched(), attempted: attempted() });
  const fieldIssue = () => shown().host ?? shown().port;

  const markEdited = (field: DirectConnectionField | null) => {
    if (field && !touched()[field]) touched.set({ ...touched(), [field]: true });
    failure.set("");
  };
  const close = () => {
    if (!saving()) closeAddHost();
  };

  const save = async () => {
    if (saving()) return;
    attempted.set(true);
    let connection: PreparedDirectConnection;
    try {
      connection = prepareDirectConnection(advancedOpen() ? draftFromConnectionUri(advancedUri()) : draft());
    } catch (error) {
      if (Object.keys(issues()).length === 0) failure.set(error instanceof Error ? error.message : "Invalid connection");
      return;
    }
    const core = props.core;
    if (!core) {
      failure.set("No hosts to save to.");
      return;
    }
    batch(() => {
      saving.set(true);
      failure.set("");
    });
    try {
      const result = await probeAndUpsertDirectConnection(core, connection, currentHostProber());
      const done = onAdded;
      saving.set(false);
      closeAddHost();
      done?.(result.hostId, { isNewHost: result.isNewHost });
    } catch (error) {
      batch(() => {
        failure.set(describeConnectionFailure(connection.uri, error));
        saving.set(false);
      });
    }
  };

  const toggleAdvanced = () => {
    if (!advancedOpen()) {
      let uri = "";
      try {
        uri = buildDirectConnectionUri(draft());
      } catch {
        uri = "";
      }
      batch(() => {
        advancedUri.set(uri);
        failure.set("");
        advancedOpen.set(true);
      });
      return;
    }
    try {
      const next = draftFromConnectionUri(advancedUri());
      batch(() => {
        host.set(next.host);
        port.set(next.port);
        useTls.set(next.useTls);
        password.set(next.password);
        failure.set("");
        advancedOpen.set(false);
      });
    } catch {
      markEdited("uri");
    }
  };

  return (
    <FormDialog
      open={stage() === "direct"}
      title="Direct connection"
      onClose={() => close()}
      pending={saving()}
      error={failure() || null}
      errorTestID="direct-host-failure"
      cancel={{ onPress: () => close(), testID: "direct-host-cancel" }}
      submit={{ label: "Connect", pendingLabel: "Connecting...", onPress: () => void save(), leftIcon: "link-2", testID: "direct-host-submit" }}
      testID="add-host-modal"
    >
      <UiText size="base" color="foreground-muted">
        Enter the address of a {APP_NAME} server.
      </UiText>
      <View class="flex-row gap-3">
        <View class="min-w-0 flex-1 gap-2">
          <FieldLabel>Host</FieldLabel>
          <TextField
            chrome="sheet"
            testID="direct-host-input"
            accessibilityLabel="Host"
            value={host()}
            placeholder="localhost"
            keyboardType="url"
            returnKeyType="next"
            readonly={saving()}
            autoFocus
            onChange={(value) => {
              host.set(value);
              markEdited("host");
            }}
            onSubmit={() => void save()}
          />
        </View>
        <View class="gap-2" style={{ width: 112 }}>
          <FieldLabel>Port</FieldLabel>
          <TextField
            chrome="sheet"
            testID="direct-port-input"
            accessibilityLabel="Port"
            value={port()}
            placeholder={String(DEFAULT_DAEMON_PORT)}
            keyboardType="number-pad"
            returnKeyType={PORT_RETURN_KEY_TYPE}
            readonly={saving()}
            onChange={(value) => {
              port.set(value);
              markEdited("port");
            }}
            onSubmit={() => void save()}
          />
        </View>
      </View>
      <If when={fieldIssue()}>
        <UiText size="base" color="destructive-text" testID="direct-host-field-error">
          {fieldIssue() ?? ""}
        </UiText>
      </If>
      <Checkbox
        checked={useTls()}
        disabled={saving()}
        accessibilityLabel="Use SSL"
        testID="direct-ssl-toggle"
        class="flex-row items-center gap-3 self-start"
        indicatorClass="items-center justify-center rounded-(--radius-legacy-2) border border-foreground/30 checked:border-accent checked:bg-accent"
        indicatorStyle={{ width: 22, height: 22 }}
        indicator={
          <If when={useTls()}>
            <View testID="direct-ssl-toggle-checked">
              <Icon name="check" size={14} color="accent-foreground" />
            </View>
          </If>
        }
        onChange={() => {
          useTls.set(!useTls());
          markEdited(null);
        }}
      >
        <FieldLabel>Use SSL</FieldLabel>
      </Checkbox>
      <View class="gap-2">
        <FieldLabel>Password</FieldLabel>
        <View class="flex-row items-center gap-2">
          <TextField
            chrome="sheet"
            testID="direct-password-input"
            accessibilityLabel="Password"
            value={password()}
            placeholder="Optional"
            masked={!passwordVisible()}
            returnKeyType="done"
            readonly={saving()}
            class="min-w-0 flex-1"
            onChange={(value) => {
              password.set(value);
              markEdited(null);
            }}
            onSubmit={() => void save()}
          />
          <View
            role="button"
            focusable
            accessibilityLabel={passwordVisible() ? "Hide password" : "Show password"}
            testID="direct-password-visibility-toggle"
            class="items-center justify-center rounded-(--radius-control) border border-transparent bg-surface2"
            style={{ width: 44, height: 44 }}
            onPress={() => passwordVisible.set(!passwordVisible())}
          >
            <Icon name={passwordVisible() ? "eye-off" : "eye"} size={18} color="foreground-muted" />
          </View>
        </View>
      </View>
      <View class="gap-2">
        <Collapsible
          open={advancedOpen()}
          class="gap-2"
          content={
            <TextField
              chrome="sheet"
              testID="direct-host-uri-input"
              accessibilityLabel="Connection URI"
              value={advancedUri()}
              placeholder={`tcp://localhost:${DEFAULT_DAEMON_PORT}?ssl=true`}
              keyboardType="url"
              returnKeyType="done"
              readonly={saving()}
              onChange={(value) => {
                advancedUri.set(value);
                markEdited("uri");
              }}
              onSubmit={() => toggleAdvanced()}
            />
          }
        >
          <View
            role="button"
            focusable
            accessibilityLabel={advancedOpen() ? "Hide advanced" : "Show advanced"}
            testID="direct-host-advanced-toggle"
            class="flex-row items-center gap-2 self-start py-1"
            onPress={() => {
              if (!saving()) toggleAdvanced();
            }}
          >
            <Icon name={advancedOpen() ? "chevron-down" : "chevron-right"} size={16} color="foreground-muted" />
            <UiText size="base" class={weightClass("medium")}>
              Advanced
            </UiText>
          </View>
        </Collapsible>
        <If when={shown().uri}>
          <UiText size="base" color="destructive-text" testID="direct-host-uri-error">
            {shown().uri ?? ""}
          </UiText>
        </If>
      </View>
    </FormDialog>
  );
}

/** Mount once where the add host flow may open (Settings mounts it). */
/** How many app-wide hosts are mounted (`SystemServices`): while one is, the settings screen's stays empty. */
const globalHosts = signal(0);

/**
 * The add host dialogs. `global`: the app-wide host (`SystemServices`). Without it (the settings screen)
 * it renders only while no app-wide host is mounted, so the dialogs never show twice.
 */
export function AddHostDialogs(props: { global?: boolean }) {
  const core = CoreContext();
  if (props.global) {
    globalHosts.set(untracked(globalHosts) + 1);
    cleanup(() => globalHosts.set(untracked(globalHosts) - 1));
  }
  return (
    <If when={props.global || globalHosts() === 0}>
      <Each of={[generation()]} key={(g) => String(g)}>
        {() => <DirectConnectionForm core={core} />}
      </Each>
    </If>
  );
}