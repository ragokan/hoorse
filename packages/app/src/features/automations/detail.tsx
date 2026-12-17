// The automation details sheet:
// a Dialog "Automation details" with Edit (where the host allows it) and Close in its footer; the name (`lg` semibold) and badge, then the
// Trigger, Action, Runs and Location sections (a top `border`, 12 pt above, gap 12, heading `base`
// semibold). Values are a muted `sm` label over `sm` text; code values are mono on `surface2`, padding 8,
// radius 2. The detail is read again (`GET …/{id}`) while open; session links read `session.get`.
import { type JSX, resource, signal, View } from "nsh";
import type { SessionInfo } from "../../core";
import {
  canEditAutomation,
  describeAction,
  describeTrigger,
  formatRunTime,
  hostAutomations,
  latestRunChild,
  outcomeLabels,
  statusLabels,
  type AutomationInfo,
} from "../../core/ext";
import { Button, cx, Dialog, Spinner, StatusBadge, UiText } from "../../ui";
import { AutomationEditDialog } from "./edit-dialog";
import { AutomationEditModel, editBlocker } from "./edit-model";
import { errorText, type AutomationHost, type AutomationRow } from "./model";

export function AutomationDetail(props: {
  row: AutomationRow;
  open: boolean;
  onClose: () => void;
  /** The sheet has gone (its exit finished). */
  onDismiss?: () => void;
  onSession: (host: AutomationHost, session: SessionInfo) => void;
}) {
  // Read while open and connected: on opening, on a reconnect and on Retry, not when another host's state changes.
  const detail = resource(
    () => (props.open && props.row.host.connected ? `${props.row.host.serverId}\0${props.row.automation.id}` : undefined),
    (_key, { signal }) => hostAutomations(props.row.host.store).get(props.row.automation.id, signal),
  );
  const error = () => (detail.error() === undefined ? null : errorText(detail.error(), "Unable to load automation"));
  const info = (): AutomationInfo => detail() ?? props.row.automation;
  const targetID = () => {
    const action = info().action;
    return action.type === "prompt" ? action.to.session : undefined;
  };
  const ts = (value?: number) => (value === undefined ? "—" : formatRunTime(value, info().tz));
  // Edit: one model per opening, seeded from the automation as shown; it stays mounted until its sheet has gone.
  const editing = signal<AutomationEditModel | null>(null);
  const editOpen = signal(false);
  const canEdit = () => props.row.host.connected && canEditAutomation(props.row.host.store) && editBlocker(info()) === null;
  const startEdit = () => {
    editing.set(new AutomationEditModel(info()));
    editOpen.set(true);
  };
  return (
    <>
    <Dialog
      open={props.open}
      onClose={props.onClose}
      onDismiss={() => props.onDismiss?.()}
      title="Automation details"
      testID="automation-detail-sheet"
      footerAlign="end"
      footer={
        <>
          <If when={canEdit()}>
            <Button variant="secondary" testID="automation-detail-edit" onPress={startEdit}>
              Edit
            </Button>
          </If>
          <Button variant="secondary" testID="automation-detail-close" onPress={props.onClose}>
            Close
          </Button>
        </>
      }
    >
      <View class="flex-row items-center justify-between gap-3">
        <View role="header" class="min-w-0 shrink">
          <UiText size="lg" weight="semibold" testID="automation-detail-name">
            {info().name}
          </UiText>
        </View>
        <StatusBadge label={statusLabels[info().status]} variant={info().status === "active" ? "success" : "muted"} />
      </View>
      <If when={error()}>
        <Section>
          <View role="alert">
            <UiText size="sm" color="destructive-text">
              {error() ?? ""}
            </UiText>
          </View>
          <Button size="sm" variant="outline" onPress={() => detail.refetch()}>
            Retry details
          </Button>
        </Section>
      </If>
      <TriggerDetails info={info()} />
      <Section title="Action">
        <Value label="Type" value={describeAction(info())} />
        <ActionValues info={info()} />
        <If when={info().action.type !== "prompt"}>
          <Value label="Timeout" value={info().timeout ?? "No limit"} />
        </If>
        <If when={info().sessionID} else={<Value label="Creating session" value="None" />}>
          <SessionLink
            host={props.row.host}
            id={info().sessionID!}
            open={props.open}
            label={targetID() === info().sessionID ? "Creating and target session" : "Creating session"}
            onSession={props.onSession}
          />
        </If>
        <If when={targetID() && targetID() !== info().sessionID}>
          <SessionLink host={props.row.host} id={targetID()!} open={props.open} label="Target session" onSession={props.onSession} />
        </If>
      </Section>
      <Section title="Runs">
        <View class="flex-row flex-wrap gap-4">
          <Value label="Run count" value={String(info().runCount)} />
          <Value label="Next run" value={ts(info().nextDueAt)} />
          <Value label="Last run" value={ts(info().lastRunAt)} />
          <Value label="Last outcome" value={info().lastOutcome ? outcomeLabels[info().lastOutcome!] : "—"} />
        </View>
        <If when={latestRunChild(info())}>
          {(childID) => (
            <SessionLink host={props.row.host} id={childID()} open={props.open} label="Latest run’s child session" onSession={props.onSession} />
          )}
        </If>
        <Value label="Last output" value={info().lastOutput ?? "—"} code />
        <If when={info().action.type === "code" || info().state !== undefined}>
          <Value label="State" value={info().state === undefined ? "—" : JSON.stringify(info().state, null, 2)} code />
        </If>
      </Section>
      <Section title="Location">
        <Value label="Host" value={props.row.host.serverName} />
        <Value label="Folder" value={info().directory} />
        <Value label="Project ID" value={info().projectID} />
        <Value label="Automation ID" value={info().id} />
        <View class="flex-row flex-wrap gap-4">
          <Value label="Created" value={ts(info().time.created)} />
          <Value label="Updated" value={ts(info().time.updated)} />
        </View>
      </Section>
    </Dialog>
    <If when={editing()}>
      {(model) => (
        <AutomationEditDialog
          model={model()}
          host={props.row.host}
          open={editOpen()}
          onClose={() => editOpen.set(false)}
          onDismiss={() => editing.set(null)}
          onSaved={() => void detail.refetch()}
        />
      )}
    </If>
    </>
  );
}

function ActionValues(props: { info: AutomationInfo }) {
  const action = () => props.info.action;
  return (
    <>
      <If when={action().type === "prompt"}>
        <Value label="Prompt" value={(action() as { prompt: string }).prompt} />
      </If>
      <If when={action().type === "shell"}>
        <Value label="Command" value={(action() as { command: string }).command} code />
      </If>
      <If when={action().type === "code"}>
        <Value label="Code Mode JavaScript" value={(action() as { code: string }).code} code />
        <Value
          label="JSON arguments"
          value={(() => {
            const args = (action() as { args?: unknown }).args;
            return args === undefined ? "—" : JSON.stringify(args, null, 2);
          })()}
          code
        />
      </If>
    </>
  );
}

function TriggerDetails(props: { info: AutomationInfo }) {
  const trigger = () => props.info.trigger;
  return (
    <Section title="Trigger">
      <Value label="When" value={describeTrigger(trigger(), props.info.tz)} />
      <If when={trigger().type === "cron"}>
        <Value label="Cron expression" value={(trigger() as { cron: string }).cron} code />
      </If>
      <Value label="Time zone" value={props.info.tz} />
      <If when={trigger().type === "event"}>
        <UiText size="sm" color="foreground-muted">
          Event triggers are created from a tool call in a local session.
        </UiText>
        <UiText size="sm" color="foreground-muted" testID="automation-detail-edit-note">
          {editBlocker(props.info) ?? ""}
        </UiText>
      </If>
      <If when={trigger().type === "event" && (trigger() as { args?: unknown }).args !== undefined}>
        <Value label="Event arguments" value={JSON.stringify((trigger() as { args?: unknown }).args, null, 2)} code />
      </If>
      <Value
        label="Expires"
        value={props.info.expires === undefined ? "Never" : formatRunTime(props.info.expires, props.info.tz)}
      />
    </Section>
  );
}

function Section(props: { title?: string; children?: JSX.Element }) {
  return (
    <View class="gap-3 border-t border-border pt-3">
      <If when={props.title}>
        <UiText size="base" weight="semibold">
          {props.title ?? ""}
        </UiText>
      </If>
      {props.children}
    </View>
  );
}

function Value(props: { label: string; value: string; code?: boolean }) {
  return (
    <View class="min-w-0 gap-1">
      <UiText size="sm" color="foreground-muted">
        {props.label}
      </UiText>
      <UiText size="sm" selectable mono={props.code} class={cx(props.code && "rounded-(--radius-legacy-2) bg-surface2 p-2")}>
        {props.value}
      </UiText>
    </View>
  );
}

/** A session the automation points at: its title and id, a spinner while read, "Go to session". */
function SessionLink(props: {
  id: string;
  label: string;
  open: boolean;
  host: AutomationHost;
  onSession: (host: AutomationHost, session: SessionInfo) => void;
}) {
  const info = resource(
    () => (props.open && props.host.connected ? props.id : undefined),
    async (id, { signal }) => (await props.host.store.api.getSession(id, signal)) as SessionInfo,
  );
  const failure = () => (info.error() === undefined ? null : errorText(info.error(), "Unable to load session"));
  return (
    <View class="min-w-0 gap-1">
      <Value label={props.label} value={info()?.title ? `${info()!.title} (${props.id})` : props.id} />
      <If when={info.loading()}>
        <Spinner size="small" color="foreground-muted" />
      </If>
      <If when={props.host.connected && info()}>
        <Button
          variant="outline"
          size="sm"
          class="self-start"
          accessibilityLabel={`Go to session: ${props.label}`}
          onPress={() => props.onSession(props.host, info()!)}
        >
          Go to session
        </Button>
      </If>
      <If when={failure()}>
        <UiText size="sm" color="foreground-muted">
          {failure() ?? ""}
        </UiText>
      </If>
    </View>
  );
}
